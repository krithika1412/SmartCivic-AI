import unittest
from unittest.mock import patch

import cv2
import numpy as np
from fastapi.testclient import TestClient

from app.cv.base import BaseImageClassifier, ImagePrediction, VisualFeatures
from app.cv.feature_extractor import extract_visual_features
from app.cv.model_loader import (
    DEFAULT_CV_ONNX_PATH,
    FallbackUncertainImageClassifier,
    OnnxCnnImageClassifier,
    preprocess_bgr_for_cnn,
    set_image_classifier,
)
from app.main import app


def encode_png(image: np.ndarray) -> bytes:
    ok, buf = cv2.imencode(".png", image)
    assert ok
    return buf.tobytes()


def make_sharp_textured_image(width: int = 1280, height: int = 960) -> np.ndarray:
    rng = np.random.default_rng(42)
    img = rng.integers(70, 190, size=(height, width, 3), dtype=np.uint8)
    # Add crisp geometric edges to ensure high Laplacian variance & edge density
    cv2.rectangle(img, (100, 100), (600, 500), (20, 20, 20), 6)
    cv2.line(img, (0, 0), (width, height), (240, 240, 240), 4)
    return img


def make_dark_blurred_image(width: int = 320, height: int = 240) -> np.ndarray:
    img = np.full((height, width, 3), 12, dtype=np.uint8)
    cv2.circle(img, (160, 120), 30, (25, 25, 25), -1)
    return cv2.GaussianBlur(img, (21, 21), 10)


class StubTrainedCvClassifier(BaseImageClassifier):
    @property
    def is_model_loaded(self) -> bool:
        return True

    def load(self) -> None:
        return None

    def predict(self, image_bgr: np.ndarray, features: VisualFeatures) -> ImagePrediction:
        return ImagePrediction(
            predicted_image_category="Pothole and road surface damage",
            visible_damage_indicators=features.visible_indicators,
            image_confidence=0.89,
            image_analysis_summary="Detected road surface damage (89% confidence).",
            model_type="custom_cnn_stub",
            model_loaded=True,
            fallback_used=False,
        )


class CvImageAnalysisTests(unittest.TestCase):
    def setUp(self) -> None:
        set_image_classifier(None)
        self.client = TestClient(app)

    def tearDown(self) -> None:
        set_image_classifier(None)

    def test_rejects_unsupported_format_empty_and_corrupted_images(self) -> None:
        bad_format = self.client.post(
            "/analyze-image",
            files=[("files", ("notes.txt", b"not an image", "text/plain"))],
        )
        self.assertEqual(bad_format.status_code, 415)

        empty_file = self.client.post(
            "/analyze-image",
            files=[("files", ("empty.png", b"", "image/png"))],
        )
        self.assertEqual(empty_file.status_code, 400)

        corrupt_file = self.client.post(
            "/analyze-image",
            files=[("files", ("corrupt.png", b"broken-bytes", "image/png"))],
        )
        self.assertEqual(corrupt_file.status_code, 400)

    def test_rejects_oversized_image(self) -> None:
        with patch("app.services.image_analysis_service.MAX_IMAGE_SIZE_BYTES", 100):
            img_bytes = encode_png(make_dark_blurred_image(64, 64))
            resp = self.client.post(
                "/analyze-image",
                files=[("files", ("big.png", img_bytes, "image/png"))],
            )
            self.assertEqual(resp.status_code, 413)

    def test_resizes_image_detects_quality_and_returns_honest_uncertain_fallback(self) -> None:
        set_image_classifier(FallbackUncertainImageClassifier())
        sharp_bytes = encode_png(make_sharp_textured_image(1280, 960))
        dark_blur_bytes = encode_png(make_dark_blurred_image(320, 240))

        resp = self.client.post(
            "/analyze-image",
            files=[
                ("files", ("road.png", sharp_bytes, "image/png")),
                ("files", ("night_blur.png", dark_blur_bytes, "image/png")),
            ],
        )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["total_images"], 2)
        self.assertEqual(body["usable_images"], 1)
        self.assertEqual(body["predicted_image_category"], "Uncertain")
        self.assertIsNone(body["image_confidence"])
        self.assertTrue(body["fallback_used"])
        self.assertFalse(body["model_loaded"])
        self.assertGreater(len(body["visible_damage_indicators"]), 0)

        road_res, blur_res = body["results"]
        self.assertEqual(road_res["quality_metrics"]["original_width"], 1280)
        self.assertEqual(road_res["quality_metrics"]["original_height"], 960)
        self.assertEqual(road_res["quality_metrics"]["resized_width"], 640)
        self.assertEqual(road_res["quality_metrics"]["resized_height"], 480)
        self.assertFalse(road_res["quality_metrics"]["is_blurred"])
        self.assertFalse(road_res["quality_metrics"]["is_too_dark"])

        self.assertTrue(blur_res["quality_metrics"]["is_blurred"])
        self.assertTrue(blur_res["quality_metrics"]["is_too_dark"])

    def test_onnx_mobilenetv3_loading_preprocessing_quality_gate_and_api_response(self) -> None:
        self.assertTrue(DEFAULT_CV_ONNX_PATH.exists(), "civic_image_model.onnx artifact missing")
        clf = OnnxCnnImageClassifier(DEFAULT_CV_ONNX_PATH)
        clf.load()
        self.assertTrue(clf.is_model_loaded)
        self.assertEqual(
            set(clf.classes),
            {
                "Garbage accumulation",
                "Overflowing waste bins",
                "Road cracks and damaged pavement",
                "Road potholes",
            },
        )

        sharp_img = make_sharp_textured_image(800, 600)
        tensor = preprocess_bgr_for_cnn(sharp_img, input_size=224)
        self.assertEqual(tensor.shape, (1, 3, 224, 224))
        self.assertEqual(str(tensor.dtype), "float32")

        # Quality gate blocks blurred/dark frame before trusting CNN logits
        dark_blur = make_dark_blurred_image(320, 240)
        blur_feats = extract_visual_features(dark_blur, (320, 240))
        blur_pred = clf.predict(dark_blur, blur_feats)
        self.assertEqual(blur_pred.predicted_image_category, "Uncertain")
        self.assertTrue(blur_pred.fallback_used)
        self.assertIsNone(blur_pred.image_confidence)

        # Low-confidence / near-tie logits trigger honest Uncertain handling
        class LowConfSession:
            def get_inputs(self):
                return [type("Inp", (), {"name": "input"})()]

            def run(self, _outputs, _feeds):
                return [np.array([[0.12, 0.10, 0.08, 0.05]], dtype=np.float32)]

        clf._session = LowConfSession()
        sharp_feats = extract_visual_features(sharp_img, (800, 600))
        low_pred = clf.predict(sharp_img, sharp_feats)
        self.assertEqual(low_pred.predicted_image_category, "Uncertain")
        self.assertTrue(low_pred.fallback_used)
        self.assertIsNotNone(low_pred.uncertainty_reason)

        # End-to-end API response using real default loaded ONNX classifier
        set_image_classifier(None)
        resp = self.client.post(
            "/analyze-image",
            files=[("files", ("street.png", encode_png(sharp_img), "image/png"))],
        )
        self.assertEqual(resp.status_code, 200)
        api_body = resp.json()
        self.assertEqual(api_body["total_images"], 1)
        self.assertTrue(api_body["model_loaded"])
        self.assertEqual(api_body["model_type"], "mobilenet_v3_small_onnx_transfer")

    def test_replaceable_trained_cv_model_provides_confidence_when_loaded(self) -> None:
        set_image_classifier(StubTrainedCvClassifier())
        sharp_bytes = encode_png(make_sharp_textured_image(640, 480))

        resp = self.client.post(
            "/analyze-image",
            files=[("files", ("pothole.png", sharp_bytes, "image/png"))],
        )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["predicted_image_category"], "Pothole and road surface damage")
        self.assertEqual(body["image_confidence"], 0.89)
        self.assertTrue(body["model_loaded"])
        self.assertFalse(body["fallback_used"])


if __name__ == "__main__":
    unittest.main()
