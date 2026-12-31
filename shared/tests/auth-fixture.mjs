// Module tests use a single fresh session per fixture user. Shell tests cover the real age boundaries.
export const authSessions = `
  create table auth.sessions (
    id uuid primary key,
    user_id uuid not null references auth.users(id) on delete cascade,
    created_at timestamptz not null default now()
  );
  create function auth.jwt() returns jsonb language sql stable as $$
    select jsonb_build_object('session_id', auth.uid())
  $$;
  create function auth.seed_test_session() returns trigger language plpgsql as $$
  begin
    insert into auth.sessions (id, user_id) values (new.id, new.id);
    return new;
  end
  $$;
  create trigger seed_test_session after insert on auth.users
    for each row execute function auth.seed_test_session();
`;
