-- 読み取り専用の事後確認。Supabase SQL Editorで実行する。
SELECT jsonb_build_object(
  'migration_count', (SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version = '20261205000200'),
  'tables', (
    SELECT jsonb_agg(jsonb_build_object(
      'name', t,
      'exists', to_regclass('public.' || t) IS NOT NULL,
      'rls', coalesce((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || t)), false),
      'anon_select', coalesce(has_table_privilege('anon', 'public.' || t, 'SELECT'), false),
      'authenticated_select', coalesce(has_table_privilege('authenticated', 'public.' || t, 'SELECT'), false),
      'service_role_select', coalesce(has_table_privilege('service_role', 'public.' || t, 'SELECT'), false)
    ))
    FROM unnest(ARRAY[
      'org_alignment_topic_owners', 'org_alignment_topic_meetings',
      'org_alignment_topic_meeting_invitees', 'org_alignment_topic_meeting_private_notes',
      'org_alignment_topic_updates'
    ]) t
  ),
  'closure_columns', (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
    AND table_name = 'org_alignment_shared_topics' AND column_name IN ('closed_at', 'closed_by')),
  'rpc_count', (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN (
      'org_alignment_is_topic_editor', 'org_alignment_assign_topic_owner',
      'org_alignment_save_topic_meeting', 'org_alignment_cancel_topic_meeting',
      'org_alignment_reply_topic_meeting', 'org_alignment_save_meeting_private_notes',
      'org_alignment_save_topic_update', 'org_alignment_close_topic'
    )),
  'meeting_count', (SELECT count(*) FROM public.org_alignment_topic_meetings),
  'invitee_count', (SELECT count(*) FROM public.org_alignment_topic_meeting_invitees),
  'private_note_count', (SELECT count(*) FROM public.org_alignment_topic_meeting_private_notes),
  'update_count', (SELECT count(*) FROM public.org_alignment_topic_updates),
  'published_topic_count', (SELECT count(*) FROM public.org_alignment_shared_topics
    WHERE publication_state = 'published' OR (publication_state IS NULL AND visibility = 'company'
      AND status IN ('published', 'in_alignment', 'action_planned', 'reflected', 'reflected_to_strategy', 'closed', 'resolved')))
);
