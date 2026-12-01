from typing import List, Tuple
import cv2
import numpy as np

from app.cv.base import VisualFeatures

MAX_RESIZE_DIMENSION = 640
MAX_DECODED_PIXELS = 40_000_000  # Guard against decompression bombs
BLUR_VARIANCE_THRESHOLD = 55.0
DARK_BRIGHTNESS_THRESHOLD = 42.0
OVEREXPOSED_BRIGHTNESS_THRESHOLD = 238.0
LOW_CONTRAST_THRESHOLD = 10.0
LOW_EDGE_DENSITY_THRESHOLD = 0.004


def decode_and_resize_image(raw_bytes: bytes) -> Tuple[np.ndarray, Tuple[int, int]]:
    """
    Decode raw image bytes via OpenCV and resize efficiently preserving aspect ratio.
    Returns (resized_bgr_image, (original_width, original_height)).
    """
    buffer = np.frombuffer(raw_bytes, dtype=np.uint8)
    image = cv2.imdecode(buffer, cv2.IMREAD_COLOR)
    if image is None or image.size == 0:
        raise ValueError("Unable to decode image content. File may be corrupted or unsupported.")

    orig_h, orig_w = image.shape[:2]
    if orig_h * orig_w > MAX_DECODED_PIXELS:
        raise ValueError("Image pixel dimensions exceed safe processing limit.")
    max_dim = max(orig_h, orig_w)
    if max_dim > MAX_RESIZE_DIMENSION:
        scale = MAX_RESIZE_DIMENSION / float(max_dim)
        new_w = max(1, int(round(orig_w * scale)))
        new_h = max(1, int(round(orig_h * scale)))
        resized = cv2.resize(image, (new_w, new_h), interpolation=cv2.INTER_AREA)
    else:
        resized = image

    return resized, (orig_w, orig_h)


def extract_visual_features(image_bgr: np.ndarray, original_size: Tuple[int, int]) -> VisualFeatures:
    """
    Extract objective OpenCV visual quality and surface/color descriptors.
    These descriptors summarize image quality and visual cues without fabricating
    semantic object-recognition confidence scores.
    """
    orig_w, orig_h = original_size
    res_h, res_w = image_bgr.shape[:2]
    total_pixels = float(res_h * res_w)

    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2HSV)

    blur_score = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    mean_brightness = float(np.mean(gray))
    contrast_std = float(np.std(gray))

    edges = cv2.Canny(gray, 80, 160)
    edge_density = float(np.count_nonzero(edges)) / total_pixels

    h_chan, s_chan, v_chan = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]

    # Vegetation / foliage green range in OpenCV HSV (H: 0..179)
    green_mask = (h_chan >= 35) & (h_chan <= 90) & (s_chan >= 40) & (v_chan >= 35)
    green_ratio = float(np.count_nonzero(green_mask)) / total_pixels

    # Dark asphalt / shadow / low-luminance surface
    dark_surface_mask = (v_chan < 85) & (s_chan < 75)
    dark_surface_ratio = float(np.count_nonzero(dark_surface_mask)) / total_pixels

    # High-saturation colorful objects/debris
    high_sat_mask = (s_chan >= 120) & (v_chan >= 50)
    high_saturation_ratio = float(np.count_nonzero(high_sat_mask)) / total_pixels

    # Bright localized glare/lamp spot
    bright_spot_mask = v_chan >= 240
    bright_spot_ratio = float(np.count_nonzero(bright_spot_mask)) / total_pixels

    # Smooth low-edge, cool/neutral low-saturation patches (possible water pooling/puddles)
    grad_x = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    grad_y = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    grad_mag = cv2.magnitude(grad_x, grad_y)
    smooth_mask = (grad_mag < 18.0) & (s_chan < 65) & (v_chan >= 60) & (v_chan <= 210)
    water_sheen_ratio = float(np.count_nonzero(smooth_mask)) / total_pixels

    is_blurred = blur_score < BLUR_VARIANCE_THRESHOLD
    is_too_dark = mean_brightness < DARK_BRIGHTNESS_THRESHOLD
    is_overexposed = mean_brightness > OVEREXPOSED_BRIGHTNESS_THRESHOLD
    is_low_detail = contrast_std < LOW_CONTRAST_THRESHOLD or edge_density < LOW_EDGE_DENSITY_THRESHOLD

    indicators: List[str] = []
    if is_blurred:
        indicators.append(f"Motion/focus blur detected (Laplacian variance {blur_score:.1f})")
    if is_too_dark:
        indicators.append(f"Underexposed / low-light scene (mean brightness {mean_brightness:.1f}/255)")
    if is_overexposed:
        indicators.append(f"Overexposed / washed-out frame (mean brightness {mean_brightness:.1f}/255)")
    if is_low_detail:
        indicators.append("Low visual texture or uniform/blank frame")

    if not is_low_detail:
        if edge_density >= 0.10:
            indicators.append("High structural edge density (rough surface, cracks, or debris texture)")
        if dark_surface_ratio >= 0.35 and not is_too_dark:
            indicators.append("Substantial dark asphalt/pavement tone region")
        if water_sheen_ratio >= 0.30 and not is_blurred:
            indicators.append("Large smooth/reflective surface region (possible standing water)")
        if green_ratio >= 0.25:
            indicators.append("Significant green foliage/vegetation presence")
        if high_saturation_ratio >= 0.18:
            indicators.append("Mixed high-saturation objects/clutter")
        if bright_spot_ratio >= 0.04 and is_too_dark:
            indicators.append("Isolated bright light source in dark surroundings")

    if not indicators:
        indicators.append("Standard outdoor scene texture extracted; no extreme visual anomalies")

    return VisualFeatures(
        original_width=orig_w,
        original_height=orig_h,
        resized_width=res_w,
        resized_height=res_h,
        blur_score=round(blur_score, 2),
        mean_brightness=round(mean_brightness, 2),
        contrast_std=round(contrast_std, 2),
        edge_density=round(edge_density, 4),
        green_ratio=round(green_ratio, 4),
        dark_surface_ratio=round(dark_surface_ratio, 4),
        high_saturation_ratio=round(high_saturation_ratio, 4),
        bright_spot_ratio=round(bright_spot_ratio, 4),
        water_sheen_ratio=round(water_sheen_ratio, 4),
        is_blurred=is_blurred,
        is_too_dark=is_too_dark,
        is_overexposed=is_overexposed,
        is_low_detail=is_low_detail,
        visible_indicators=indicators,
    )
