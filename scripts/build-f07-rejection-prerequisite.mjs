// Print the guarded SQL, or import it for a disposable PostgreSQL rehearsal.
// This generator opens no database connection.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function buildRejectionPrerequisite(entity = "session") {
  const contracts = {
    session: ["f8ce42e2b57fe2a34b187bc3e1c5536e", "fe7f0231dfa0f6a9a4a8b2753732b3bb"],
    customer_tab: ["c3bdf24959adf17d7a7b2afbb0a9b05b", "9b684b6f028eab03c5643e7cd051b5f2"]
  };
  if (!Object.hasOwn(contracts, entity)) throw new Error("Unknown rejection prerequisite.");
  const [beforeBody, reviewedBody] = contracts[entity];
  const source = readFileSync(new URL("../supabase/phase4-reject-rpcs.sql", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const pattern = String.raw`^(create or replace function public\.reject_${entity}\(payload jsonb\)\nreturns jsonb\nlanguage plpgsql\nsecurity definer\nset search_path = public\nas \$\$([\s\S]*?)^\$\$;)`;
  const match = source.match(new RegExp(pattern, "m"));
  if (!match || createHash("md5").update(match[2]).digest("hex") !== reviewedBody) {
    throw new Error("The reviewed rejection definition changed. Requalify before generating this prerequisite.");
  }
  return `-- F07 production prerequisite, rehearsed locally. Submit only to the verified production project after approval.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';
do $guard$
declare
  session_oid oid := 'public.reject_${entity}(jsonb)'::regprocedure;
  target pg_proc%rowtype;
  acl_before aclitem[];
  before_body text;
  dependency record;
  dependency_body text;
begin
  select * into strict target from pg_proc where oid = session_oid;
  before_body := md5(replace(target.prosrc, chr(13), ''));
  if before_body not in ('${beforeBody}', '${reviewedBody}')
    or target.proowner <> 'postgres'::regrole or not target.prosecdef
    or target.proconfig is distinct from array['search_path=public']
    or target.prorettype <> 'jsonb'::regtype
    or not has_function_privilege('authenticated', session_oid, 'execute')
    or not has_function_privilege('service_role', session_oid, 'execute')
    or has_function_privilege('anon', session_oid, 'execute')
  then raise exception 'Unqualified legacy ${entity} source, owner, search path or grants'; end if;
  acl_before := target.proacl;
  for dependency in select * from (values
    ('public.current_user_has_org_access(text)','a6b90aa583618011bd6eb831c56fc5e9'),
    ('public.current_user_org_role(text)','c3501e6bd66e231e4e102eb920845767'),
    ('public.raise_operational_rpc_error(text,text,jsonb)','27f5764055a2d53878218d893802b3fb'),
    ('public.patch_app_state_array_by_id(jsonb,jsonb)','bfc6c1575f00c14f4a6546a450d51b2b')
  ) as deps(signature, body_md5) loop
    select md5(replace(prosrc, chr(13), '')) into dependency_body from pg_proc where oid = to_regprocedure(dependency.signature);
    if dependency_body is distinct from dependency.body_md5 then
      raise exception 'Unqualified helper %', dependency.signature;
    end if;
  end loop;
  if before_body <> '${reviewedBody}' then
    execute $definition$${match[1]}$definition$;
  end if;
  select * into strict target from pg_proc where oid = session_oid;
  if md5(replace(target.prosrc, chr(13), '')) <> '${reviewedBody}'
    or target.proacl is distinct from acl_before or target.proowner <> 'postgres'::regrole
    or target.proconfig is distinct from array['search_path=public'] or not target.prosecdef
  then raise exception 'Post-install legacy ${entity} verification failed'; end if;
end;
$guard$;
commit;
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(buildRejectionPrerequisite(process.argv[2]));
}
