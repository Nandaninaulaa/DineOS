// Fail CI if a client entrypoint references privileged Supabase credentials.
// Not a substitute for bundle review or server authorization tests.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
const root = process.cwd();
const files = [];
function visit(dir) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, item.name);
    if (item.isDirectory()) visit(full);
    else if (/\.[cm]?[jt]sx?$/.test(item.name)) files.push(full);
  }
}
visit(join(root, 'src'));
const forbidden = /\b(?:SUPABASE_SERVICE_ROLE_KEY|createServiceRoleClient|createSupabaseAdminClient|NEXT_PUBLIC_[A-Z0-9_]*SERVICE_ROLE[A-Z0-9_]*)\b/;
let failed = false;
for (const file of files) {
  const source = readFileSync(file, 'utf8');
  const browserEntry = relative(root, file).replaceAll('\\', '/') === 'src/lib/supabase/client.ts'
    || /^\s*['"]use client['"];?/m.test(source);
  if (browserEntry && forbidden.test(source)) {
    console.error('Privileged Supabase reference in browser module: ' + relative(root, file));
    failed = true;
  }
}
if (failed) process.exitCode = 1;
else console.log('No privileged Supabase references found in browser entrypoints (' + files.length + ' source files scanned).');
