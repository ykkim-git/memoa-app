-- 초대 기록 테이블을 늘리지 않고 그룹 행 하나에 현재 코드의 해시와 만료만 보관합니다.
ALTER TABLE public.groups
  ADD COLUMN IF NOT EXISTS invite_code_hash text,
  ADD COLUMN IF NOT EXISTS invite_expires_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS groups_invite_code_hash_unique_idx
  ON public.groups (invite_code_hash)
  WHERE invite_code_hash IS NOT NULL;

CREATE OR REPLACE FUNCTION public.create_group_invite(p_group_id uuid)
RETURNS TABLE(code text, expires_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  actor_id uuid := auth.uid();
  generated_code text;
  expiration_time timestamptz := now() + interval '7 days';
  attempt integer;
BEGIN
  IF actor_id IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;

  PERFORM 1
  FROM public.groups
  WHERE id = p_group_id AND owner_id = actor_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'GROUP_OWNER_REQUIRED';
  END IF;

  FOR attempt IN 1..5 LOOP
    generated_code := upper(substr(replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 16));
    BEGIN
      UPDATE public.groups
      SET invite_code_hash = md5(generated_code),
          invite_expires_at = expiration_time
      WHERE id = p_group_id AND owner_id = actor_id;

      RETURN QUERY SELECT generated_code, expiration_time;
      RETURN;
    EXCEPTION WHEN unique_violation THEN
      IF attempt = 5 THEN
        RAISE;
      END IF;
    END;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.join_group_with_invite(
  p_code text,
  p_display_name text
)
RETURNS TABLE(group_id uuid, group_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  actor_id uuid := auth.uid();
  clean_code text := upper(trim(coalesce(p_code, '')));
  clean_display_name text := trim(coalesce(p_display_name, ''));
  target_group_id uuid;
  target_group_name text;
BEGIN
  IF actor_id IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;

  IF clean_code !~ '^[0-9A-F]{16}$' THEN
    RAISE EXCEPTION 'INVITE_CODE_INVALID';
  END IF;

  IF char_length(clean_display_name) < 1 OR char_length(clean_display_name) > 30 THEN
    RAISE EXCEPTION 'DISPLAY_NAME_INVALID';
  END IF;

  SELECT id, name
  INTO target_group_id, target_group_name
  FROM public.groups
  WHERE invite_code_hash = md5(clean_code)
    AND invite_expires_at > now()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITE_CODE_INVALID';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.group_members WHERE user_id = actor_id
  ) THEN
    RAISE EXCEPTION 'ALREADY_IN_GROUP';
  END IF;

  INSERT INTO public.group_members (group_id, user_id, display_name, role)
  VALUES (target_group_id, actor_id, clean_display_name, 'member');

  RETURN QUERY SELECT target_group_id, target_group_name;
END;
$$;

REVOKE ALL ON FUNCTION public.create_group_invite(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_group_invite(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.join_group_with_invite(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_group_with_invite(text, text) TO authenticated;
