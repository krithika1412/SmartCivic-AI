import unittest
from unittest.mock import patch

import cv2
import numpy as np
from fastapi.testclient import TestClient

from app.cv.base import BaseImageClassifier, ImagePrediction, VisualFeatures
from app.cv.model_loader import set_image_classifier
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
