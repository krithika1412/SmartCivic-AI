-- SmartCivic AI — Migration 0004: Storage Bucket & Realtime Publication

-- ============================================================================
-- 1. Storage bucket for complaint media attachments (private bucket)
-- ============================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'complaint-media',
  'complaint-media',
  false,
  10485760, -- 10 MB per file
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'application/pdf']
)
ON CONFLICT (id) DO NOTHING;

-- Storage objects RLS: paths are structured as `<user_id>/<complaint_id>/<filename>`
DROP POLICY IF EXISTS "complaint_media_storage_upload" ON storage.objects;
CREATE POLICY "complaint_media_storage_upload" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'complaint-media'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "complaint_media_storage_read" ON storage.objects;
CREATE POLICY "complaint_media_storage_read" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'complaint-media'
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR public.is_db_admin()
      OR public.get_db_user_role() IN ('officer', 'department_head', 'supervisor')
    )
  );

DROP POLICY IF EXISTS "complaint_media_storage_delete" ON storage.objects;
CREATE POLICY "complaint_media_storage_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'complaint-media'
    AND ((storage.foldername(name))[1] = auth.uid()::text OR public.is_db_admin())
  );

-- ============================================================================
-- 2. Enable Supabase Realtime for live complaint & notification feeds
-- ============================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.complaints;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.complaint_history;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END $$;
