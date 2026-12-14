#!/usr/bin/env python3
"""Owner controls: moderation, invitations, limits, pausing, retention. OWNER-RUN; asks for the database password.

  python3 -I scripts/ops/admin.py <project-ref> <command>

  status                              storage use, what is paused, retention, files waiting to be removed
  pause registrations | uploads       stop new accounts, or new photos (memories stay available)
  maintenance [message]               close the app to members (account deletion still works)
  resume                              uploads on, maintenance off
  resume registrations                accept invited people again
  limits [<name> <value>]             show or change a limit
  invite <email> | uninvite <email>
  retention                           show the setting
  retention <30|90|180|365|permanent> change it (photos are permanent unless you set this)
  purge                               delete the photos that are past the retention period
  reports | remove <post-id> | ban <user-id> | unban <user-id> | resolve <report-id>
  audit                               the last 40 owner actions

Nothing is deleted without typing the confirmation shown. The terms promise action on reports within 24 hours."""
import hashlib, importlib.util, pathlib, sys

_spec = importlib.util.spec_from_file_location("ourviyo_common", pathlib.Path(__file__).with_name("common.py"))
common = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(common)
stop, psql = common.stop, common.psql

LIMITS = {"max_accounts": (0, 100000), "storage_total_limit_mb": (0, 1000000), "storage_user_limit_mb": (0, 100000),
          "storage_warn_percent": (1, 100), "retention_notice_days": (14, 365)}

STATUS = """select 'registration: ' || registration_mode || E'\\nuploads: ' || case when uploads_paused then 'PAUSED' else 'on' end
  || E'\\nmaintenance: ' || case when maintenance_mode then 'ON' else 'off' end
  || E'\\nphoto storage: ' || (private.photo_bytes() / 1048576) || ' of ' || storage_total_limit_mb || ' MB (warning at ' || storage_warn_percent || '%)'
  || case when private.photo_bytes() >= storage_total_limit_mb::bigint * 1048576 then '  FULL: uploads are refused'
          when private.photo_bytes() >= storage_total_limit_mb::bigint * 1048576 * storage_warn_percent / 100 then '  WARNING: running low' else '' end
  || E'\\naccounts: ' || (select count(*) from auth.users u where not private.is_demo_account(u.id)) || ' of ' || max_accounts
  || E'\\nper account: ' || storage_user_limit_mb || ' MB'
  || E'\\nretention: ' || coalesce(retention_days || ' days, deletions allowed from ' || retention_effective_at::date, 'permanent')
  || E'\\nfiles waiting to be removed: ' || (select count(*) from public.storage_cleanup_queue where dead_at is null)
  || ', stuck: ' || (select count(*) from public.storage_cleanup_queue where dead_at is not null)
  from public.app_config;"""


def email_hex(email):
    e = email.strip().lower()
    if "@" not in e or len(e) > 254:
        stop("that is not an email address")
    return hashlib.sha256(e.encode()).hexdigest()


def audit(action, **detail):
    """Only checked ids, digests and fixed words reach this."""
    pairs = ", ".join(f"'{k}', '{v}'" for k, v in detail.items())
    return f"insert into private.admin_audit (action, detail) values ('{action}', jsonb_build_object({pairs}));\n"


def config(change):
    return f"update public.app_config set {change};\n" + STATUS


def plan(command, args):
    """(SQL, confirmation phrase or None). Every value placed in SQL is validated here."""
    if command == "status" and not args:
        return STATUS, None
    if command == "pause" and args == ["registrations"]:
        return config("registration_mode = 'closed'"), None
    if command == "pause" and args == ["uploads"]:
        return config("uploads_paused = true"), None
    if command == "resume" and not args:
        return config("uploads_paused = false, maintenance_mode = false, maintenance_message = null"), None
    if command == "resume" and args == ["registrations"]:
        return config("registration_mode = 'invite'"), None
    if command == "maintenance":
        message = " ".join(args).strip()
        if len(message) > 200 or "\\" in message or not message.isprintable():
            stop("the message must be plain text of at most 200 characters")
        text = "'" + message.replace("'", "''") + "'" if message else "null"
        return config(f"maintenance_mode = true, maintenance_message = {text}"), "MAINTENANCE"
    if command == "limits" and not args:
        return STATUS, None
    if command == "limits" and len(args) == 2:
        name, value = args
        low, high = LIMITS.get(name) or stop("unknown limit; one of " + ", ".join(LIMITS))
        if not value.isdigit() or not low <= int(value) <= high:
            stop(f"{name} takes a whole number from {low} to {high}")
        return config(f"{name} = {int(value)}"), None
    if command == "retention" and not args:
        return STATUS, None
    if command == "retention" and args == ["permanent"]:
        return config("retention_days = null"), None
    if command == "retention" and len(args) == 1 and args[0] in ("30", "90", "180", "365"):
        return config(f"retention_days = {int(args[0])}"), f"KEEP {int(args[0])} DAYS"
    if command == "reports" and not args:
        return ("select r.id, r.created_at, r.reason, coalesce(r.note, ''), r.post_id, r.reported_user_id, coalesce(d.caption, ''), coalesce(d.display_path, '')\n"
                "  from public.photo_reports r left join public.daily_posts d on d.id = r.post_id where r.resolved_at is null order by r.created_at;"), None
    if command == "audit" and not args:
        return "select at::timestamptz(0), actor, action, detail from private.admin_audit order by id desc limit 40;", None
    if command == "remove" and len(args) == 1:
        post = common.uuid_arg(args[0])
        return (f"do $$ begin perform private.delete_post_core(d.user_id, now(), d.id, false) from public.daily_posts d where d.id = '{post}';\n"
                "  if not found then raise exception 'no photo with that id'; end if; end $$;\n"
                + audit("remove", post=post) + "select 'removed';"), "DELETE PHOTO"
    if command == "ban" and len(args) == 1:
        user = common.uuid_arg(args[0])
        return (f"update auth.users set banned_until = now() + interval '100 years' where id = '{user}';\n"
                f"delete from auth.sessions where user_id = '{user}';\n" + audit("ban", user=user)
                + f"select 'banned ' || count(*) from auth.users where id = '{user}';"), "BAN"
    if command == "unban" and len(args) == 1:
        user = common.uuid_arg(args[0])
        return f"update auth.users set banned_until = null where id = '{user}';\n" + audit("unban", user=user) + "select 'unbanned';", None
    if command == "resolve" and len(args) == 1:
        report = common.uuid_arg(args[0])
        return f"update public.photo_reports set resolved_at = now() where id = '{report}';\n" + audit("resolve", report=report) + "select 'resolved';", None
    if command in ("invite", "uninvite") and len(args) == 1:
        digest = email_hex(args[0])
        change = (f"insert into public.signup_allowlist (email_sha256) values (decode('{digest}', 'hex')) on conflict do nothing;\n" if command == "invite"
                  else f"delete from public.signup_allowlist where email_sha256 = decode('{digest}', 'hex');\n")
        return change + audit(command, email_sha256=digest) + f"select '{command} done';", None
    stop("unknown command\n" + __doc__)


def confirmed(phrase):
    return input(f"This cannot be taken lightly. Type {phrase} to continue: ").strip() == phrase


def purge(env):
    due = psql(env, "select count(*), count(distinct user_id) from private.retention_due(now());\n").strip().split("|")
    photos, people = int(due[0]), int(due[1])
    if photos == 0:
        print("Nothing is due for deletion.")
        return
    print(f"{photos} photos belonging to {people} people are past the retention period. Deleting them cannot be undone.")
    if not confirmed(f"DELETE {photos} PHOTOS"):
        stop("not confirmed; nothing was deleted")
    print(psql(env, f"select private.purge_expired_photos({photos});\n").strip() + " photos deleted. The files are removed within a few minutes.")
    if photos == 100:
        print("A purge takes 100 at a time: run purge again for the rest.")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    ref, command, args = common.project(sys.argv[1]), sys.argv[2], sys.argv[3:]
    if command == "purge" and not args:
        purge(common.backup.connection(ref))
    else:
        script, phrase = plan(command, args)          # validate before asking for the password
        env = common.backup.connection(ref)
        if phrase and not confirmed(phrase):
            stop("not confirmed; nothing was changed")
        print(psql(env, "begin;\n" + script + "\ncommit;\n").strip() or "nothing to show")   # the action and its audit row together
