"""
Transfer-learning training pipeline for SmartCivic AI Civic Infrastructure Image Classification.

Trains a MobileNetV3-Small CNN (ImageNet-1K pretrained weights via torchvision) on verified,
permissive-license public civic datasets, enforces SHA-256 + perceptual deduplication before
splitting 70% train / 15% validation / 15% test to prevent data leakage, evaluates per-class
metrics + confusion matrix on the unseen test split, and exports:
  - ai-service/app/cv/artifacts/civic_image_model.onnx
  - ai-service/app/cv/artifacts/civic_image_model_meta.json

Supported open-license built-in datasets (verified HTTP access, permissive licenses):
  1. Road potholes                  -> Ryukijano/Pothole-detection-Yolov8 (CC BY 4.0)
  2. Road cracks and damaged pavement -> mohammadnajeeb/concrete_crack_images Positive split (CC BY 4.0)
  3. Garbage accumulation           -> pedropro/TACO outdoor litter photos (MIT)
  4. Overflowing waste bins         -> Akhila-9849/Garbage_Bin_overflow_images (CC BY 4.0)

Optional local dataset folders inside `--extra-dir/<Class Name>/` can supply additional classes
(e.g., Drainage blockage, Water leakage, Broken streetlights, Fallen trees, Damaged public
infrastructure) when curated externally (such as Kaggle CC0 Urban Issues Dataset).
"""

from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
import io
import json
from pathlib import Path
import random
from typing import Dict, List, Optional, Tuple
import zipfile

import httpx
import numpy as np
from PIL import Image, ImageOps
from sklearn.metrics import accuracy_score, classification_report, confusion_matrix
from sklearn.model_selection import train_test_split
import torch
import torch.nn as nn
from torch.utils.data import DataLoader, Dataset
from torchvision import models, transforms

IMAGENET_MEAN = [0.485, 0.456, 0.406]
IMAGENET_STD = [0.229, 0.224, 0.225]
INPUT_SIZE = 224
DEFAULT_CONFIDENCE_THRESHOLD = 0.55

DATASET_PROVENANCE = {
    "Road potholes": {
        "source": "HuggingFace: Ryukijano/Pothole-detection-Yolov8 (Roboflow Universe potholes-detection-d4rma)",
        "license": "CC BY 4.0",
        "url": "https://huggingface.co/datasets/Ryukijano/Pothole-detection-Yolov8",
    },
    "Road cracks and damaged pavement": {
        "source": "HuggingFace: mohammadnajeeb/concrete_crack_images (Positive cracked surface subset)",
        "license": "CC BY 4.0",
        "url": "https://huggingface.co/datasets/mohammadnajeeb/concrete_crack_images",
    },
    "Garbage accumulation": {
        "source": "HuggingFace: keremberke/garbage-object-detection (Roboflow garbage-classification-3)",
        "license": "CC BY 4.0",
        "url": "https://huggingface.co/datasets/keremberke/garbage-object-detection",
    },
    "Overflowing waste bins": {
        "source": "HuggingFace: Akhila-9849/Garbage_Bin_overflow_images",
        "license": "CC BY 4.0",
        "url": "https://huggingface.co/datasets/Akhila-9849/Garbage_Bin_overflow_images",
    },
}

UNAVAILABLE_DEFAULT_CLASSES = {
    "Drainage blockage": "No clean unauthenticated permissive image-classification dataset available (robotics/hydraulic data excluded).",
    "Water leakage": "No clean unauthenticated permissive burst-water-pipe street photo dataset available (sensor telemetry excluded).",
    "Broken streetlights": "Zenodo StreetCare dataset (CC BY 4.0) exceeds 150 GB and monitors day/night ON/OFF status rather than structural pole damage.",
    "Fallen trees": "Covered in Kaggle Urban Issues Dataset (CC0), which requires Kaggle authentication.",
    "Damaged public infrastructure": "Covered in Kaggle Urban Issues Dataset (CC0), which requires Kaggle authentication.",
}


def compute_dhash(img: Image.Image, hash_size: int = 8) -> str:
    gray = img.convert("L").resize((hash_size + 1, hash_size), Image.Resampling.BILINEAR)
    pixels = np.asarray(gray, dtype=np.int16)
    diff = pixels[:, 1:] > pixels[:, :-1]
    bits = "".join("1" if val else "0" for val in diff.flatten())
    return f"{int(bits, 2):016x}"


def validate_and_save_rgb(raw_bytes: bytes, dest_path: Path, seen_hashes: set[str]) -> bool:
    try:
        with Image.open(io.BytesIO(raw_bytes)) as opened:
            img = ImageOps.exif_transpose(opened).convert("RGB")
            if img.width < 48 or img.height < 48:
                return False
            dhash = compute_dhash(img)
            sha = hashlib.sha256(raw_bytes).hexdigest()[:16]
            key = f"{sha}:{dhash}"
            if sha in seen_hashes or dhash in seen_hashes or key in seen_hashes:
                return False
            seen_hashes.add(sha)
            seen_hashes.add(dhash)
            seen_hashes.add(key)
            dest_path.parent.mkdir(parents=True, exist_ok=True)
            img.save(dest_path, format="JPEG", quality=92)
            return True
    except Exception:
        return False


def download_potholes(out_dir: Path, max_images: int, seen_hashes: set[str]) -> int:
    count = 0
    with httpx.Client(timeout=20.0, follow_redirects=True) as client:
        for split in ("train", "valid", "test"):
            if count >= max_images:
                break
            api_url = f"https://huggingface.co/api/datasets/Ryukijano/Pothole-detection-Yolov8/tree/main/{split}/images"
            rows = client.get(api_url).json()
            if not isinstance(rows, list):
                continue
            for item in rows:
                if count >= max_images:
                    break
                rel_path = item.get("path", "")
                if not rel_path.lower().endswith((".jpg", ".jpeg", ".png")):
                    continue
                raw_url = f"https://huggingface.co/datasets/Ryukijano/Pothole-detection-Yolov8/resolve/main/{rel_path}"
                resp = client.get(raw_url)
                if resp.status_code == 200:
                    dest = out_dir / f"pothole_{count:04d}.jpg"
                    if validate_and_save_rgb(resp.content, dest, seen_hashes):
                        count += 1
    return count


def download_road_cracks(out_dir: Path, cache_dir: Path, max_images: int, seen_hashes: set[str]) -> int:
    zip_path = cache_dir / "concrete_crack_validation.zip"
    if not zip_path.exists():
        url = "https://huggingface.co/datasets/mohammadnajeeb/concrete_crack_images/resolve/main/data/validation.zip"
        with httpx.Client(timeout=120.0, follow_redirects=True) as client:
            with client.stream("GET", url) as resp:
                resp.raise_for_status()
                zip_path.parent.mkdir(parents=True, exist_ok=True)
                with zip_path.open("wb") as fh:
                    for chunk in resp.iter_bytes():
                        fh.write(chunk)

    count = 0
    with zipfile.ZipFile(zip_path, "r") as zf:
        # Select strictly labeled cracked surface images ("Positive")
        members = [
            name
            for name in zf.namelist()
            if "/Positive/" in name or name.startswith("Positive/")
        ]
        random.Random(42).shuffle(members)
        for member in members:
            if count >= max_images:
                break
            if not member.lower().endswith((".jpg", ".jpeg", ".png")):
                continue
            raw = zf.read(member)
            dest = out_dir / f"crack_{count:04d}.jpg"
            if validate_and_save_rgb(raw, dest, seen_hashes):
                count += 1
    return count


def download_garbage_collection(out_dir: Path, cache_dir: Path, max_images: int, seen_hashes: set[str]) -> int:
    zip_path = cache_dir / "garbage_valid.zip"
    if not zip_path.exists():
        url = "https://huggingface.co/datasets/keremberke/garbage-object-detection/resolve/main/data/valid.zip"
        with httpx.Client(timeout=120.0, follow_redirects=True) as client:
            with client.stream("GET", url) as resp:
                resp.raise_for_status()
                zip_path.parent.mkdir(parents=True, exist_ok=True)
                with zip_path.open("wb") as fh:
                    for chunk in resp.iter_bytes():
                        fh.write(chunk)

    count = 0
    with zipfile.ZipFile(zip_path, "r") as zf:
        members = [
            name
            for name in zf.namelist()
            if name.lower().endswith((".jpg", ".jpeg", ".png"))
        ]
        random.Random(42).shuffle(members)
        for member in members:
            if count >= max_images:
                break
            raw = zf.read(member)
            dest = out_dir / f"garbage_{count:04d}.jpg"
            if validate_and_save_rgb(raw, dest, seen_hashes):
                count += 1
    return count


def download_overflowing_bins(out_dir: Path, max_images: int, seen_hashes: set[str]) -> int:
    count = 0
    with httpx.Client(timeout=20.0, follow_redirects=True) as client:
        rows = client.get(
            "https://huggingface.co/api/datasets/Akhila-9849/Garbage_Bin_overflow_images/tree/main"
        ).json()
        if not isinstance(rows, list):
            return 0
        candidates = [
            x.get("path", "")
            for x in rows
            if isinstance(x, dict) and str(x.get("path", "")).lower().endswith((".jpg", ".jpeg", ".png"))
        ]
        random.Random(42).shuffle(candidates)
        for rel_path in candidates:
            if count >= max_images:
                break
            raw_url = f"https://huggingface.co/datasets/Akhila-9849/Garbage_Bin_overflow_images/resolve/main/{rel_path}"
            try:
                resp = client.get(raw_url)
                if resp.status_code == 200:
                    dest = out_dir / f"overflow_bin_{count:04d}.jpg"
                    if validate_and_save_rgb(resp.content, dest, seen_hashes):
                        count += 1
            except Exception:
                continue
    return count


def collect_extra_classes(extra_dir: Optional[Path], dataset_dir: Path, seen_hashes: set[str]) -> Dict[str, int]:
    added: Dict[str, int] = {}
    if not extra_dir or not extra_dir.exists():
        return added
    for cls_dir in sorted(extra_dir.iterdir()):
        if not cls_dir.is_dir():
            continue
        cls_name = cls_dir.name
        target_dir = dataset_dir / cls_name
        cnt = 0
        for img_path in sorted(cls_dir.rglob("*")):
            if img_path.suffix.lower() not in {".jpg", ".jpeg", ".png", ".webp"}:
                continue
            dest = target_dir / f"extra_{cnt:04d}.jpg"
            if validate_and_save_rgb(img_path.read_bytes(), dest, seen_hashes):
                cnt += 1
        if cnt > 0:
            added[cls_name] = cnt
    return added


class ImagePathDataset(Dataset):
    def __init__(self, samples: List[Tuple[Path, int]], transform: transforms.Compose) -> None:
        self.samples = samples
        self.transform = transform

    def __len__(self) -> int:
        return len(self.samples)

    def __getitem__(self, idx: int) -> Tuple[torch.Tensor, int]:
        path, label = self.samples[idx]
        with Image.open(path) as img:
            rgb = img.convert("RGB")
            return self.transform(rgb), label


def train_and_export(
    *,
    work_dir: Path,
    artifact_onnx_path: Path,
    artifact_meta_path: Path,
    max_per_class: int = 240,
    epochs_head: int = 4,
    epochs_finetune: int = 6,
    batch_size: int = 24,
    extra_dir: Optional[Path] = None,
) -> Dict[str, object]:
    random.seed(42)
    np.random.seed(42)
    torch.manual_seed(42)

    cache_dir = work_dir / "_cache"
    dataset_dir = work_dir / "processed_images"
    seen_hashes: set[str] = set()

    class_folders = {
        "Road potholes": dataset_dir / "Road potholes",
        "Road cracks and damaged pavement": dataset_dir / "Road cracks and damaged pavement",
        "Garbage accumulation": dataset_dir / "Garbage accumulation",
        "Overflowing waste bins": dataset_dir / "Overflowing waste bins",
    }

    # Pre-seed deduplication hashes from any already downloaded class images
    for folder in class_folders.values():
        if folder.exists():
            for existing_file in folder.glob("*.jpg"):
                raw = existing_file.read_bytes()
                seen_hashes.add(hashlib.sha256(raw).hexdigest()[:16])

    existing_counts = {
        cls_name: len(list(folder.glob("*.jpg"))) if folder.exists() else 0
        for cls_name, folder in class_folders.items()
    }
    print(f"Existing image counts before sync: {existing_counts}")

    if existing_counts["Road potholes"] < 60:
        n_pot = download_potholes(class_folders["Road potholes"], max_per_class, seen_hashes)
        print(f"Downloaded potholes={n_pot}")
    if existing_counts["Road cracks and damaged pavement"] < 60:
        n_crk = download_road_cracks(
            class_folders["Road cracks and damaged pavement"], cache_dir, max_per_class, seen_hashes
        )
        print(f"Downloaded road cracks={n_crk}")
    if existing_counts["Garbage accumulation"] < 60:
        n_gar = download_garbage_collection(
            class_folders["Garbage accumulation"], cache_dir, max_per_class, seen_hashes
        )
        print(f"Downloaded garbage={n_gar}")
    if existing_counts["Overflowing waste bins"] < 60:
        n_bin = download_overflowing_bins(
            class_folders["Overflowing waste bins"], max_per_class, seen_hashes
        )
        print(f"Downloaded overflowing bins={n_bin}")

    collect_extra_classes(extra_dir, dataset_dir, seen_hashes)

    # Collect class-indexed image list after deduplication
    class_names = sorted(
        d.name for d in dataset_dir.iterdir() if d.is_dir() and len(list(d.glob("*.jpg"))) >= 20
    )
    if len(class_names) < 2:
        raise RuntimeError(f"Insufficient classes found in {dataset_dir}: {class_names}")

    all_paths: List[Path] = []
    all_labels: List[int] = []
    class_counts: Dict[str, int] = {}
    for label_idx, cls_name in enumerate(class_names):
        imgs = sorted((dataset_dir / cls_name).glob("*.jpg"))[:max_per_class]
        class_counts[cls_name] = len(imgs)
        all_paths.extend(imgs)
        all_labels.extend([label_idx] * len(imgs))

    # Strict 70% train / 15% validation / 15% test stratified split
    x_train, x_temp, y_train, y_temp = train_test_split(
        all_paths,
        all_labels,
        test_size=0.30,
        stratify=all_labels,
        random_state=42,
    )
    x_val, x_test, y_val, y_test = train_test_split(
        x_temp,
        y_temp,
        test_size=0.50,
        stratify=y_temp,
        random_state=42,
    )
    print(f"Splits -> train={len(x_train)}, val={len(x_val)}, test={len(x_test)}, counts={class_counts}")

    train_tfms = transforms.Compose(
        [
            transforms.RandomResizedCrop(INPUT_SIZE, scale=(0.75, 1.0)),
            transforms.RandomHorizontalFlip(),
            transforms.ColorJitter(brightness=0.2, contrast=0.2, saturation=0.15),
            transforms.ToTensor(),
            transforms.Normalize(mean=IMAGENET_MEAN, std=IMAGENET_STD),
        ]
    )
    eval_tfms = transforms.Compose(
        [
            transforms.Resize(256),
            transforms.CenterCrop(INPUT_SIZE),
            transforms.ToTensor(),
            transforms.Normalize(mean=IMAGENET_MEAN, std=IMAGENET_STD),
        ]
    )

    train_loader = DataLoader(ImagePathDataset(list(zip(x_train, y_train)), train_tfms), batch_size=batch_size, shuffle=True)
    val_loader = DataLoader(ImagePathDataset(list(zip(x_val, y_val)), eval_tfms), batch_size=batch_size, shuffle=False)
    test_loader = DataLoader(ImagePathDataset(list(zip(x_test, y_test)), eval_tfms), batch_size=batch_size, shuffle=False)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = models.mobilenet_v3_small(weights=models.MobileNet_V3_Small_Weights.DEFAULT)
    in_features = model.classifier[3].in_features
    model.classifier[3] = nn.Linear(in_features, len(class_names))
    model = model.to(device)

    criterion = nn.CrossEntropyLoss(label_smoothing=0.05)

    def run_eval(loader: DataLoader) -> Tuple[float, List[int], List[int]]:
        model.eval()
        preds: List[int] = []
        trues: List[int] = []
        with torch.no_grad():
            for x_batch, y_batch in loader:
                logits = model(x_batch.to(device))
                preds.extend(logits.argmax(dim=1).cpu().tolist())
                trues.extend(y_batch.tolist())
        return float(accuracy_score(trues, preds)), trues, preds

    # Stage 1: Train classification head with frozen feature extractor
    for param in model.features.parameters():
        param.requires_grad = False
    optimizer = torch.optim.AdamW(model.classifier.parameters(), lr=1e-3, weight_decay=1e-4)

    best_val_acc = -1.0
    best_state = {k: v.cpu().clone() for k, v in model.state_dict().items()}

    for epoch in range(1, epochs_head + 1):
        model.train()
        for x_batch, y_batch in train_loader:
            optimizer.zero_grad()
            loss = criterion(model(x_batch.to(device)), y_batch.to(device))
            loss.backward()
            optimizer.step()
        val_acc, _, _ = run_eval(val_loader)
        print(f"[Head Epoch {epoch}/{epochs_head}] val_acc={val_acc:.4f}")
        if val_acc > best_val_acc:
            best_val_acc = val_acc
            best_state = {k: v.cpu().clone() for k, v in model.state_dict().items()}

    # Stage 2: Fine-tune top MobileNetV3 blocks + head
    for idx, block in enumerate(model.features):
        for param in block.parameters():
            param.requires_grad = idx >= 7

    optimizer = torch.optim.AdamW(
        [p for p in model.parameters() if p.requires_grad],
        lr=3e-4,
        weight_decay=1e-4,
    )
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, epochs_finetune))

    for epoch in range(1, epochs_finetune + 1):
        model.train()
        for x_batch, y_batch in train_loader:
            optimizer.zero_grad()
            loss = criterion(model(x_batch.to(device)), y_batch.to(device))
            loss.backward()
            optimizer.step()
        scheduler.step()
        val_acc, _, _ = run_eval(val_loader)
        print(f"[FineTune Epoch {epoch}/{epochs_finetune}] val_acc={val_acc:.4f}")
        if val_acc >= best_val_acc:
            best_val_acc = val_acc
            best_state = {k: v.cpu().clone() for k, v in model.state_dict().items()}

    # Evaluate strictly once on unseen test split
    model.load_state_dict(best_state)
    model = model.to(torch.device("cpu"))
    model.eval()
    test_acc, y_true_test, y_pred_test = run_eval(test_loader)

    report = classification_report(
        y_true_test,
        y_pred_test,
        target_names=class_names,
        output_dict=True,
        zero_division=0,
    )
    cm = confusion_matrix(y_true_test, y_pred_test).tolist()
    print(f"\nHeld-Out Test Accuracy: {test_acc:.4f}")
    print(classification_report(y_true_test, y_pred_test, target_names=class_names, zero_division=0))
    print("Confusion Matrix:", cm)

    # Export to ONNX (native format matching .onnx extension)
    artifact_onnx_path.parent.mkdir(parents=True, exist_ok=True)
    dummy_input = torch.randn(1, 3, INPUT_SIZE, INPUT_SIZE, dtype=torch.float32)
    torch.onnx.export(
        model,
        dummy_input,
        str(artifact_onnx_path),
        input_names=["input"],
        output_names=["logits"],
        dynamic_axes={"input": {0: "batch_size"}, "logits": {0: "batch_size"}},
        opset_version=13,
        dynamo=False,
    )

    metadata = {
        "model_type": "mobilenet_v3_small_onnx_transfer",
        "backbone": "torchvision.models.mobilenet_v3_small (ImageNet-1K pretrained)",
        "serialization_format": "onnx",
        "artifact_filename": artifact_onnx_path.name,
        "trained_at_utc": datetime.now(timezone.utc).isoformat(),
        "classes": class_names,
        "input_size": INPUT_SIZE,
        "mean": IMAGENET_MEAN,
        "std": IMAGENET_STD,
        "confidence_threshold": DEFAULT_CONFIDENCE_THRESHOLD,
        "dataset_splits": {
            "train": len(x_train),
            "validation": len(x_val),
            "test": len(x_test),
            "per_class_total": class_counts,
            "deduplication": "SHA-256 + 8x8 dHash across all downloaded samples prior to stratified 70/15/15 split",
        },
        "dataset_provenance": {k: v for k, v in DATASET_PROVENANCE.items() if k in class_names},
        "evaluation": {
            "best_validation_accuracy": round(best_val_acc, 4),
            "test_accuracy": round(test_acc, 4),
            "macro_f1": round(float(report["macro avg"]["f1-score"]), 4),
            "weighted_f1": round(float(report["weighted avg"]["f1-score"]), 4),
            "per_class": {
                cls_name: {
                    "precision": round(float(report[cls_name]["precision"]), 4),
                    "recall": round(float(report[cls_name]["recall"]), 4),
                    "f1_score": round(float(report[cls_name]["f1-score"]), 4),
                    "support": int(report[cls_name]["support"]),
                }
                for cls_name in class_names
            },
            "confusion_matrix": cm,
        },
        "unavailable_classes": UNAVAILABLE_DEFAULT_CLASSES,
    }
    artifact_meta_path.write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    print(f"Saved ONNX model -> {artifact_onnx_path} ({artifact_onnx_path.stat().st_size / 1e6:.2f} MB)")
    print(f"Saved metadata   -> {artifact_meta_path}")
    return metadata


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Train SmartCivic AI MobileNetV3 CV Classifier")
    parser.add_argument("--work-dir", type=Path, default=Path(__file__).resolve().parents[1] / "training_data")
    parser.add_argument(
        "--out-onnx",
        type=Path,
        default=Path(__file__).resolve().parents[1] / "app" / "cv" / "artifacts" / "civic_image_model.onnx",
    )
    parser.add_argument(
        "--out-meta",
        type=Path,
        default=Path(__file__).resolve().parents[1] / "app" / "cv" / "artifacts" / "civic_image_model_meta.json",
    )
    parser.add_argument("--max-per-class", type=int, default=220)
    parser.add_argument("--epochs-head", type=int, default=4)
    parser.add_argument("--epochs-finetune", type=int, default=6)
    parser.add_argument("--extra-dir", type=Path, default=None)
    args = parser.parse_args()

    train_and_export(
        work_dir=args.work_dir,
        artifact_onnx_path=args.out_onnx,
        artifact_meta_path=args.out_meta,
        max_per_class=args.max_per_class,
        epochs_head=args.epochs_head,
        epochs_finetune=args.epochs_finetune,
        extra_dir=args.extra_dir,
    )
