module.exports = {
  apps: [
    {
      name: 'newtrack-whatsapp',
      script: 'server.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '900M',
      env: {
        NODE_ENV: 'production'
      }
    }
  ]
};
