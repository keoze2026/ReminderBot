// PM2 process config — keeps the bot running 24/7 and restarts it on crash.
//
//   npm install -g pm2
//   npm run build                       # compile TS -> dist/
//   pm2 start ecosystem.config.js       # start under PM2
//   pm2 save                            # remember it across reboots
//   pm2 startup                         # print the command to run on boot
//
// Handy afterwards:  pm2 logs "Reminder bot"   |   pm2 restart "Reminder bot"
module.exports = {
  apps: [
    {
      name: 'Reminder bot',
      script: 'dist/index.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_restarts: 50,
      restart_delay: 5000, // wait 5s between restarts so a flapping network doesn't hot-loop
      watch: false,
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
