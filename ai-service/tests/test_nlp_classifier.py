import unittest

from fastapi.testclient import TestClient

from app.main import app
from app.ml.base import (
    AlternativeCategoryScore,
    BaseComplaintClassifier,
    ClassificationPrediction,
)
from app.ml.model_loader import set_complaint_classifier
from app.ml.taxonomy import MAIN_CATEGORIES, UNKNOWN_FALLBACK_CATEGORY


class StubReplaceableClassifier(BaseComplaintClassifier):
    def __init__(self) -> None:
        self.loaded = False

    def load(self) -> None:
        self.loaded = True

    def predict(
        self,
        title: str,
        description: str,
        confidence_threshold: float = 0.25,
    ) -> ClassificationPrediction:
        return ClassificationPrediction(
            predicted_category="Streetlights",
            predicted_subcategory="Streetlight completely out",
            confidence=0.91,
            alternative_categories=[
                AlternativeCategoryScore(
                    category="Electricity-related public infrastructure",
                    confidence=0.06,
                )
            ],
            keywords=["streetlight", "dark"],
            reason="Stubbed replaceable classifier response.",
            model_type="stub_replaceable_model",
            fallback_used=False,
        )


class NlpClassificationEndpointTests(unittest.TestCase):
    def setUp(self) -> None:
        set_complaint_classifier(None)
        self.client = TestClient(app)

    def tearDown(self) -> None:
        set_complaint_classifier(None)

    def test_input_validation_rejects_short_or_blank_fields(self) -> None:
        resp_short = self.client.post(
            "/analyze-text",
            json={"title": "ab", "description": "no"},
        )
        self.assertEqual(resp_short.status_code, 422)

        resp_blank = self.client.post(
            "/analyze-text",
            json={"title": "   ", "description": "       "},
        )
        self.assertEqual(resp_blank.status_code, 422)

    def test_analyze_text_classifies_all_main_categories_with_structured_output(self) -> None:
        cases = [
            ("Roads and potholes", "Deep pothole on MG Road", "Huge crater in asphalt road damaging tires."),
            ("Streetlights", "Streetlights completely out", "All street lamps on 4th Cross are dark at night."),
            ("Water supply", "Burst drinking water pipeline", "Clean tap water gushing from main underground pipe."),
            ("Drainage and sewage", "Overflowing sewage manhole", "Raw sewer wastewater spilling out of choked drain."),
            ("Garbage and waste management", "Overflowing garbage bin", "Uncollected household trash bags piling on sidewalk."),
            ("Electricity-related public infrastructure", "Exposed live power cable", "Sparking electric transformer and dangling overhead wire."),
            ("Public safety hazards", "Open excavation pit", "Unbarricaded deep construction trench without safety barrier."),
            ("Traffic and road obstructions", "Traffic signal malfunctioning", "Intersection traffic lights off causing gridlock and missing sign."),
            ("Public property damage", "Vandalized bus shelter", "Shattered glass and graffiti covering municipal bus stop."),
            ("Parks and public spaces", "Fallen tree in park", "Uprooted tree and broken bench blocking park jogging track."),
            ("Pollution", "Toxic black smoke from waste burning", "Thick chemical exhaust and severe air pollution near homes."),
        ]

        for expected_category, title, description in cases:
            resp = self.client.post(
                "/analyze-text",
                json={"title": title, "description": description},
            )
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertEqual(body["predicted_category"], expected_category)
            self.assertIn(body["predicted_category"], MAIN_CATEGORIES)
            self.assertTrue(body["predicted_subcategory"])
            self.assertGreaterEqual(body["confidence"], body["confidence_threshold"])
            self.assertFalse(body["fallback_used"])
            self.assertEqual(body["model_type"], "tfidf_logistic_regression_baseline")
            self.assertIsInstance(body["alternative_categories"], list)
            self.assertGreater(len(body["alternative_categories"]), 0)
            self.assertIsInstance(body["keywords"], list)
            self.assertGreater(len(body["keywords"]), 0)
            self.assertTrue(body["reason"])

    def test_unknown_text_triggers_confidence_threshold_fallback(self) -> None:
        resp = self.client.post(
            "/analyze-text",
            json={
                "title": "xyzzy plugh",
                "description": "qwertyuiop asdfghjkl zxcvbnm unknown tokens",
            },
        )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["predicted_category"], UNKNOWN_FALLBACK_CATEGORY)
        self.assertTrue(body["fallback_used"])
        self.assertEqual(body["model_type"], "tfidf_logistic_regression_fallback")

    def test_classifier_implementation_is_replaceable(self) -> None:
        stub = StubReplaceableClassifier()
        stub.load()
        set_complaint_classifier(stub)

        resp = self.client.post(
            "/analyze-text",
            json={
                "title": "Dark street lamp",
                "description": "Pole light is out outside the school.",
            },
        )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["model_type"], "stub_replaceable_model")
        self.assertEqual(body["predicted_category"], "Streetlights")
        self.assertEqual(body["confidence"], 0.91)

    def test_handles_typos_short_descriptions_and_pollution_subcategories(self) -> None:
        cases = [
            ("Roads and potholes", "Big pothol on rod", "Cracked asphalt potholes breaking cars."),
            ("Garbage and waste management", "Garbag overflow", "Trash bins not collectd in ward 3."),
            ("Water supply", "No watr supply", "Dry taps without drinking water pressure."),
            ("Streetlights", "Streatlight out", "Lamp post dark at night near cross road."),
            ("Drainage and sewage", "Blockd drian", "Overflowing sewag manhole on street."),
            ("Pollution", "Air polution smok", "Factory smoke fumes polluting air quality."),
            ("Pollution", "Water pollution in lake", "Industrial dye effluents polluting pond water."),
            ("Pollution", "Loud DJ nois polution", "Deafening loudspeaker noise after midnight."),
        ]
        for expected_cat, title, desc in cases:
            resp = self.client.post("/analyze-text", json={"title": title, "description": desc})
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertEqual(body["predicted_category"], expected_cat, msg=f"Failed for {title}: {body}")
            self.assertFalse(body["fallback_used"])
            self.assertTrue(body["predicted_subcategory"])

        pollution_sub_resp = self.client.post(
            "/analyze-text",
            json={
                "title": "Deafening late night DJ noise",
                "description": "Excessive decibel noise pollution shaking residential windows past midnight.",
            },
        )
        self.assertEqual(pollution_sub_resp.status_code, 200)
        self.assertEqual(pollution_sub_resp.json()["predicted_category"], "Pollution")
        self.assertEqual(pollution_sub_resp.json()["predicted_subcategory"], "Noise pollution")


if __name__ == "__main__":
    unittest.main()
