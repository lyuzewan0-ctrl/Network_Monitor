const {installation,CONFIG_FILE} = require('../network-monitor.config.cjs');
const fs = require('node:fs');
const path = require('node:path');
module.exports = { apps: [{
  name: 'proxy-sync', cwd: path.join(__dirname, '../proxy-sync'), script: path.join(__dirname, '../proxy-sync/proxy-sync.mjs'),
  interpreter: installation.nodeExecutable, instances: 1, exec_mode: 'fork', autorestart: true,
  restart_delay: 5000, kill_timeout: 15000, max_memory_restart: '160M',
  out_file: path.join(__dirname, 'logs/connectivity-out.log'), error_file: path.join(__dirname, 'logs/connectivity-error.log'),
  merge_logs: true, time: false,
}, {
  name: 'mihomo-kuma', cwd: __dirname, script: path.join(__dirname, 'service.mjs'),
  interpreter: installation.nodeExecutable, instances: 1, exec_mode: 'fork',
  autorestart: true, restart_delay: 5000, min_uptime: 10000, max_restarts: 20,
  // Allow the old and replacement city databases to coexist during monthly updates.
  kill_timeout: 60000, max_memory_restart: '576M',
  out_file: path.join(__dirname, 'logs/out.log'), error_file: path.join(__dirname, 'logs/error.log'),
  merge_logs: true, time: false, env: { NODE_ENV: 'production' },
}, {
  name: 'mihomo-stability', cwd: __dirname, script: path.join(__dirname, 'stability-server.mjs'),
  interpreter: installation.nodeExecutable, instances: 1, exec_mode: 'fork',
  node_args: '--max-old-space-size=160 --max-semi-space-size=8',
  autorestart: true, restart_delay: 3000, min_uptime: 10000, max_restarts: 20,
  kill_timeout: 5000, max_memory_restart: '320M',
  out_file: path.join(__dirname, 'logs/stability-out.log'), error_file: path.join(__dirname, 'logs/stability-error.log'),
  merge_logs: true, time: false, env: { NODE_ENV: 'production' },
}, {
  name: 'mihomo-chain', cwd: __dirname, script: path.join(__dirname, 'chain-service.mjs'),
  interpreter: installation.nodeExecutable, instances: 1, exec_mode: 'fork',
  autorestart: true, restart_delay: 5000, min_uptime: 10000, max_restarts: 20,
  kill_timeout: 60000, max_memory_restart: '640M',
  out_file: path.join(__dirname, 'logs/chain-out.log'), error_file: path.join(__dirname, 'logs/chain-error.log'),
  merge_logs: true, time: false, env: { NODE_ENV: 'production' },
}, {name:'mihomo-subscriptions',cwd:__dirname,script:path.join(__dirname,'subscription-service.mjs'),interpreter: installation.nodeExecutable,instances:1,exec_mode:'fork',autorestart:true,restart_delay:5000,kill_timeout:10000,max_memory_restart:'320M',out_file:path.join(__dirname,'logs/subscriptions-out.log'),error_file:path.join(__dirname,'logs/subscriptions-error.log'),merge_logs:true,env:{NODE_ENV:'production'}}] };

for (const app of module.exports.apps) {
  app.env = { ...app.env, NETWORK_MONITOR_CONFIG: fs.existsSync(CONFIG_FILE) ? CONFIG_FILE : '',
    PM2_HOME: installation.pm2Home };
  if (process.platform === 'win32') Object.assign(app.env, {
    USERPROFILE: installation.userProfile, APPDATA: installation.appData, LOCALAPPDATA: installation.localAppData,
  });
}
