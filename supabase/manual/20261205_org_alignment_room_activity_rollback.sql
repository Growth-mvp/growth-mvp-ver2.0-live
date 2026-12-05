-- ロールバック専用。活動データまたは終了記録がある場合は中止し、先に内容を退避する。
BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.org_alignment_topic_owners)
    OR EXISTS (SELECT 1 FROM public.org_alignment_topic_meetings)
    OR EXISTS (SELECT 1 FROM public.org_alignment_topic_meeting_invitees)
    OR EXISTS (SELECT 1 FROM public.org_alignment_topic_meeting_private_notes)
    OR EXISTS (SELECT 1 FROM public.org_alignment_topic_updates)
    OR EXISTS (SELECT 1 FROM public.org_alignment_shared_topics WHERE closed_at IS NOT NULL OR closed_by IS NOT NULL)
  THEN
    RAISE EXCEPTION 'org_alignment_room_activity_data_exists: export data before rollback';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.org_alignment_close_topic(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.org_alignment_save_topic_update(uuid, uuid, uuid, uuid, integer, text, jsonb, boolean);
DROP FUNCTION IF EXISTS public.org_alignment_save_meeting_private_notes(uuid, uuid, uuid, uuid, text);
DROP FUNCTION IF EXISTS public.org_alignment_reply_topic_meeting(uuid, uuid, uuid, text);
DROP FUNCTION IF EXISTS public.org_alignment_cancel_topic_meeting(uuid, uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.org_alignment_save_topic_meeting(uuid, uuid, uuid, uuid, timestamptz, text, text, uuid[]);
DROP FUNCTION IF EXISTS public.org_alignment_assign_topic_owner(uuid, uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.org_alignment_is_topic_editor(uuid, uuid, uuid);

DROP TABLE public.org_alignment_topic_updates;
DROP TABLE public.org_alignment_topic_meeting_private_notes;
DROP TABLE public.org_alignment_topic_meeting_invitees;
DROP TABLE public.org_alignment_topic_meetings;
DROP TABLE public.org_alignment_topic_owners;
ALTER TABLE public.org_alignment_shared_topics DROP COLUMN closed_at, DROP COLUMN closed_by;

COMMIT;
