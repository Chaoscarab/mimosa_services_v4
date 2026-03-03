module.exports = {
  apps: [
    {
      name: 'mimosa-main',
      script: './index.js',
      instances: 1,
      exec_mode: 'fork',
      watch: false,
      max_memory_restart: '2G',  // Increased from 1G to reduce restarts
      env: {
        NODE_ENV: 'production',  // Default to production
        PORT: 3000
      },
      env_development: {
        NODE_ENV: 'development',  // Only use development when explicitly specified
        PORT: 3000
      },
      env_production: {
        NODE_ENV: 'production',
        PORT: 3000
      },
      error_file: './logs/pm2/error.log',
      out_file: './logs/pm2/out.log',
      log_file: './logs/pm2/combined.log',
      time: true,
      autorestart: true,
      max_restarts: 10,
      min_uptime: '10s',
      listen_timeout: 10000,
      kill_timeout: 5000,
      wait_ready: false,
      // cron_restart: '0 0 * * *', // Disabled - using Node.js scheduler instead
      merge_logs: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z'
    }
    // mimosa-devtest-api removed - development testing API not present in production
  ],

  deploy: {
    production: {
      user: 'deploy',
      host: 'services.mimosamessenger.com',
      ref: 'origin/main',
      repo: 'git@github.com:Chaoscarab/mimosa_services_v3.git',
      path: '/var/www/mimosa_services_v3',
      'pre-deploy-local': '',
      'post-deploy': 'npm install && pm2 reload ecosystem.config.js --env production --only mimosa-main',
      'pre-setup': ''
    },
    development: {
      user: 'deploy',
      host: 'dev-server.com',
      ref: 'origin/develop',
      repo: 'git@github.com:Chaoscarab/mimosa_services_v3.git',
      path: '/var/www/mimosa_services_v3',
      'pre-deploy-local': '',
      'post-deploy': 'npm install && pm2 reload ecosystem.config.js --env development',
      'pre-setup': ''
    }
  }
};
