# Custom Civic Image Dataset & Training Structure

Place labeled training images under subdirectories matching the 7 civic evidence categories:

- `Pothole and road surface damage/`
- `Flooding and water accumulation/`
- `Garbage accumulation/`
- `Damaged public infrastructure/`
- `Fallen trees or obstructions/`
- `Broken streetlights or visible infrastructure damage/`
- `Open drainage or exposed hazards/`

When suitable model weights (`civic_image_model.joblib` or an ONNX/CNN adapter implementing `BaseImageClassifier`) are placed in `app/cv/artifacts/`, `model_loader.py` will automatically load them. Without trained weights, the service extracts OpenCV quality/visual indicators and honestly returns `predicted_image_category: "Uncertain"` with `image_confidence: null`.
