import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';

export async function coreBuildId(root) {
  const files = ['server.mjs', 'lib/coordinator.mjs', 'lib/activity.mjs', 'lib/http-server.mjs', 'lib/owner-access.mjs', 'lib/aliases.mjs', 'lib/policy.mjs', 'lib/build-id.mjs', 'lib/roadmap.mjs', 'lib/rules.mjs', 'lib/storage.mjs', 'lib/uploads.mjs', 'lib/app-access.mjs', 'lib/project-access.mjs', 'lib/online-access.mjs', 'lib/device-access.mjs', 'lib/device-sync.mjs', 'lib/project-requests.mjs', 'lib/project-setup.mjs', 'lib/client-setup.mjs', 'lib/wake.mjs', 'lib/client.mjs', 'lib/mcp.mjs', 'lib/mcp-tools.mjs', 'lib/remote-mcp.mjs', 'lib/agent-hub.mjs', 'lib/git-workspace.mjs', 'lib/project-metadata.mjs', 'online-server.mjs'];
  const hash = createHash('sha256');for (const file of files) {hash.update(file + '\0');hash.update(await readFile(path.join(root, file)));}
  return hash.digest('hex').slice(0, 24);
}
