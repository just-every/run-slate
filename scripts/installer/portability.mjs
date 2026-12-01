import { RerError } from '@runeditrun/rer/errors';
// Product bindings and restore policy run in a captured worker; Base owns archives.
async function transfer(context, direction) {
  const { root, path, store, signal, operationToken } = context;
  if (context.target === 'remote') {
    if (direction !== 'export') throw new RerError('restore_refused', 'Remote import is unsupported; restore into a separate empty local installation first.', 4);
    const { main } = await import('@runeditrun/rer/modules/portability/cli');
    await main(['export', '--origin', context.origin, '--session-file', context.sessionFile, '--out', path]);
    return { target: 'remote', path };
  }
  const [command, args] = (await import('./settings.mjs')).migrationCommand();
  await store.run('Applying local data migrations', command, args, { cwd: root, signal,
    env: { ...process.env, RER_LOCAL_OPERATION: operationToken, WRANGLER_SEND_METRICS: 'false' } });
  const child = store.spawn('Moving Slate installation data', process.execPath,
    ['--import', 'tsx', 'scripts/installer/portability-worker.mjs', direction, path, ...(context.journal ? [context.journal] : [])], { cwd: root, signal,
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  child.on('message', message => {
    if (typeof message?.progress === 'string') store.report(message.progress);
  });
  let output = '';
  child.stdout.on('data', bytes => { output = (output + bytes).slice(-1024 * 1024); });
  const status = await new Promise(resolve => { child.once('error', () => resolve(1)); child.once('close', resolve); });
  await store.stop(child);
  let result; try { result = JSON.parse(output.trim().split('\n').at(-1)); } catch {}
  if (status !== 0 || !result?.ok) throw new RerError(result?.exitCode === 4 ? 'restore_refused' : 'transfer_failed', result?.reason ?? 'Local data transfer failed; inspect the private capture log.', result?.exitCode ?? 1);
  delete result.ok; return { target: 'local', ...result };
}
export const portability = { remote: true, export: context => transfer(context, 'export'), import: context => transfer(context, 'import') };
