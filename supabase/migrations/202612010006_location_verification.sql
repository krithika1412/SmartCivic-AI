-- SmartCivic AI — Migration 0006: Geolocation Verification Status on Complaints

ALTER TABLE public.complaints
  ADD COLUMN IF NOT EXISTS location_verification_status text NOT NULL DEFAULT 'unverified'
    CHECK (location_verification_status IN (
      'verified_polygon',
      'manual_unverified',
      'outside_boundaries',
      'missing_boundaries',
      'unverified'
    )),
  ADD COLUMN IF NOT EXISTS needs_location_verification boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_complaints_needs_location_verification
  ON public.complaints (needs_location_verification)
  WHERE needs_location_verification = true;
