// One program, four jobs. Each only loads the code it needs.
const role = process.argv[2] || '';
(async () => {
  if (role === '--version') return void console.log(VERSION); // lets an update prove that it runs
  (await import('./log.js')).logToFile(role.slice(2) || 'start');
  if (['', '--stop', '--background', '--updated'].includes(role)) return (await import('./launcher.js')).launch(role);
  if (role === '--supervise') await import('./supervisor.js');
  else if (role === '--web') await import('./server.js');
  else if (role === '--relay') await import('./relay.js');
})().catch((e) => { console.error('Could not start:', e); setTimeout(() => process.exit(1), 300); }); // the watchdog tries again
