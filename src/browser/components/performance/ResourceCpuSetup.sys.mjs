/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const SYSTEMCTL = '/usr/bin/systemctl';
const UNITS = [
  ['app-gnome-org.astian.midori_browser-.scope', 'Scope'],
  ['app-org.astian.midori_browser-.scope', 'Scope'],
  ['app-org.astian.midori_browser@.service', 'Service'],
];
let pending = null;

function run(path, args) {
  return new Promise(resolve => {
    const file = Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile);
    file.initWithPath(path);
    const process = Cc['@mozilla.org/process/util;1'].createInstance(Ci.nsIProcess);
    process.init(file);
    process.runwAsync(args, args.length, {
      observe(subject, topic) {
        resolve(topic === 'process-finished' ? process.exitValue : -1);
      },
    });
  });
}

async function prepare(resource) {
  if (!await IOUtils.exists(SYSTEMCTL)) return 'not-installed';
  const membership = await IOUtils.readUTF8('/proc/self/cgroup');
  const manager = /^0::(\/[^\r\n]*\/user@[1-9][0-9]*\.service)(?:\/[^\r\n]*)?$/m.exec(membership);
  if (!manager) return 'unavailable';
  const controllers = (await IOUtils.readUTF8(
    `/sys/fs/cgroup${manager[1]}/cgroup.controllers`)).trim().split(/\s+/);
  if (!controllers.includes('cpu') || resource === 'memory' && !controllers.includes('memory')) {
    return 'unavailable';
  }
  let config = Services.env.get('XDG_CONFIG_HOME');
  if (!config.startsWith('/')) {
    config = PathUtils.join(Services.dirsvc.get('Home', Ci.nsIFile).path, '.config');
  }
  const files = UNITS.map(([unit, section]) => ({
    directory: PathUtils.join(config, 'systemd', 'user', `${unit}.d`),
    content: `[${section}]\nDelegate=cpu memory\n`,
  }));
  for (const file of files) {
    file.path = PathUtils.join(file.directory, '50-midori-cpu-delegation.conf');
    file.exists = await IOUtils.exists(file.path);
    if (file.exists && await IOUtils.readUTF8(file.path) !== file.content) return 'error';
  }
  for (const file of files) {
    if (file.exists) continue;
    await IOUtils.makeDirectory(file.directory, { permissions: 0o700 });
    await IOUtils.writeUTF8(file.path, file.content, { mode: 'create' });
  }
  const code = await run(SYSTEMCTL, ['--user', '--no-ask-password', 'daemon-reload']);
  return code === 0 ? 'session-required' : 'error';
}

export const ResourceCpuSetup = {
  async prepare(resource = 'cpu') {
    if (!['cpu', 'memory'].includes(resource)) throw new Error('invalid-resource');
    while (pending) await pending;
    pending = prepare(resource);
    try {
      return await pending;
    } finally {
      pending = null;
    }
  },
};
