CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  openid text NOT NULL UNIQUE,
  display_name varchar(12) NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_active_idx ON sessions(user_id, expires_at) WHERE revoked_at IS NULL;

CREATE TABLE spaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type text NOT NULL CHECK (type IN ('personal', 'shared')),
  name varchar(20) NOT NULL,
  owner_user_id uuid NOT NULL REFERENCES users(id),
  personal_user_id uuid UNIQUE REFERENCES users(id),
  deleted_at timestamptz,
  deleted_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((type = 'personal' AND personal_user_id IS NOT NULL) OR (type = 'shared' AND personal_user_id IS NULL))
);
CREATE INDEX spaces_owner_idx ON spaces(owner_user_id, type, deleted_at);

CREATE TABLE memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  role text NOT NULL CHECK (role IN ('owner', 'member')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed', 'left', 'account_deleted')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  last_read_activity_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(space_id, user_id)
);
CREATE INDEX memberships_user_idx ON memberships(user_id, status);
CREATE INDEX memberships_space_idx ON memberships(space_id, status);

CREATE TABLE lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('watch', 'go', 'eat', 'learn', 'play', 'wish')),
  verb varchar(1) NOT NULL,
  name varchar(20) NOT NULL,
  hint varchar(60) NOT NULL,
  sort_order smallint NOT NULL CHECK (sort_order BETWEEN 0 AND 5),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(space_id, category),
  UNIQUE(space_id, sort_order)
);

CREATE TABLE items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  list_id uuid NOT NULL REFERENCES lists(id),
  title varchar(40) NOT NULL,
  note varchar(500) NOT NULL DEFAULT '',
  plan_date date,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL REFERENCES users(id),
  updated_by uuid NOT NULL REFERENCES users(id),
  completed_by uuid REFERENCES users(id),
  deleted_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  deleted_at timestamptz
);
CREATE INDEX items_space_status_idx ON items(space_id, status, plan_date) WHERE deleted_at IS NULL;
CREATE INDEX items_list_status_idx ON items(list_id, status, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX items_recycle_idx ON items(deleted_at) WHERE deleted_at IS NOT NULL;

CREATE TABLE reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  proposer_user_id uuid NOT NULL REFERENCES users(id),
  recipient_user_id uuid NOT NULL REFERENCES users(id),
  scheduled_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('pending_confirmation', 'scheduled', 'sending', 'sent', 'cancelled', 'expired', 'failed', 'delivery_unknown')),
  attempt_count smallint NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 3),
  next_attempt_at timestamptz,
  locked_at timestamptz,
  confirmed_at timestamptz,
  sent_at timestamptz,
  failed_at timestamptz,
  cancelled_reason text NOT NULL DEFAULT '',
  last_error_code text NOT NULL DEFAULT '',
  message_id text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reminders_recipient_idx ON reminders(recipient_user_id, status, scheduled_at);
CREATE INDEX reminders_due_idx ON reminders(status, scheduled_at, next_attempt_at);
CREATE UNIQUE INDEX reminders_one_active_idx ON reminders(item_id, recipient_user_id)
  WHERE status IN ('pending_confirmation', 'scheduled', 'sending');

CREATE TABLE invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE,
  created_by uuid NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX invites_space_idx ON invites(space_id, status, expires_at);

CREATE TABLE activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES users(id),
  actor_name varchar(20) NOT NULL,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id uuid,
  target_title varchar(80) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX activities_space_idx ON activities(space_id, created_at DESC);
