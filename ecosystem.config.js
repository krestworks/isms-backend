// PM2 process manager configuration for production deployment
// Usage: pm2 start ecosystem.config.js --env production
//
// Install PM2 globally: npm install -g pm2
// Start:   pm2 start ecosystem.config.js --env production
// Reload:  pm2 reload isms-api          (zero-downtime)
// Stop:    pm2 stop isms-api
// Logs:    pm2 logs isms-api
// Monitor: pm2 monit

module.exports = {
  apps: [
    {
      name: "isms-api",
      script: "index.js",
      instances: "max",          // one per CPU core (cluster mode)
      exec_mode: "cluster",
      autorestart: true,
      watch: false,              // never watch in production
      max_memory_restart: "512M",

      env: {
        NODE_ENV: "development",
        PORT: 5000,
      },

      env_production: {
        NODE_ENV: "production",
        PORT: 5000,
      },

      // Log management
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
      error_file: "logs/error.log",
      out_file: "logs/out.log",
      merge_logs: true,
      log_file: "logs/combined.log",

      // Restart policy
      exp_backoff_restart_delay: 100,  // exponential backoff on restart
      max_restarts: 10,
      min_uptime: "5s",

      // Graceful shutdown — wait up to 10s for in-flight requests
      kill_timeout: 10000,
      listen_timeout: 5000,
      shutdown_with_message: true,
    },
  ],
};
