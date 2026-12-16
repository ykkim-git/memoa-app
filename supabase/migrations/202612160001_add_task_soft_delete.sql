-- 숨김 처리된 할 일을 보관할 nullable timestamp를 추가합니다.
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

-- 활성 할 일 그룹 조회에서 deleted_at IS NULL 조건을 효율적으로 처리합니다.
CREATE INDEX IF NOT EXISTS tasks_active_group_created_at_idx
  ON public.tasks (group_id, created_at DESC)
  WHERE deleted_at IS NULL;
