// Upstream reapplies saved runtime paths on every configuration reload, even
// when they are defaults. The LazyCat bind and database are deployment settings.
import fs from 'node:fs';
import path from 'node:path';
const file = path.resolve(process.argv[2] || '/app','ui/server/services/pilotdeckConfig.js');
const source = fs.readFileSync(file,'utf8');
const marker = '  return env;\n}\n\nexport function applyConfigToProcessEnv(config)';
const fixed = `  // Deployment-owned paths survive legacy settings and hot reload.
  env.PILOT_HOME = '/lzcapp/var/PilotDeck/.pilotdeck-state';
  env.DATABASE_PATH = '/lzcapp/var/PilotDeck/.pilotdeck-state/auth.db';
  env.WORKSPACES_ROOT = '/lzcapp/var/PilotDeck';
${marker}`;
if (!source.includes(fixed)) {
  if (source.split(marker).length !== 2) throw new Error('Unexpected upstream runtime environment adapter');
  fs.writeFileSync(file,source.replace(marker,fixed));
}

const generalFile = path.resolve(process.argv[2] || '/app','ui/server/utils/generalWorkspace.js');
let general = fs.readFileSync(generalFile,'utf8');
const complete = '// LazyCat store General used the volume root.';
if (!general.includes(complete)) {
  function replaceOne(before,after) {
    if (general.split(before).length !== 2) throw new Error('Unexpected upstream General workspace implementation');
    general = general.replace(before,after);
  }
  replaceOne('requireEmpty = false, workspaceId','requireEmpty = false, requireNew = false, workspaceId');
  replaceOne('    if (requireEmpty && existing', "    if (requireNew && existing) throw Object.assign(new Error('General workspace name is already in use.'), { code: 'EEXIST' });\n    if (requireEmpty && existing");
  replaceOne('await fs.mkdir(candidate, { recursive: true, mode: 0o700 });','await fs.mkdir(candidate, { recursive: !requireNew, mode: 0o700 });');
  replaceOne('requireEmpty: suffix > 1 && candidate !== state?.directory','requireNew: candidate !== state?.directory');
  const first = '    // The previous managed directory was';
  const last = '    // Only mark migration complete';
  if (general.split(first).length !== 2 || general.split(last).length !== 2 || general.indexOf(first) >= general.indexOf(last)) {
    throw new Error('Unexpected upstream General migration');
  }
  general = general.slice(0,general.indexOf(first)) + `    ${complete}
    // Only import a named predecessor whose ownership marker was validated above.
    if (migrationSource) {
        await assertSafeLocation(migrationSource.directory, env);
        await migrateLegacyGeneralWorkspace({ source: migrationSource.directory, destination: candidate,
            pilotHome: prepared.realPilotHome, sourceLabel: 'PilotDeck' });
    }
` + general.slice(general.indexOf(last));
  fs.writeFileSync(generalFile,general);
}
