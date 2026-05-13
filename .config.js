require('dotenv').config();

// Parse CORS origins from environment variable
const parseCorsOrigins = () => {
    const origins = process.env.CORS_ORIGINS;
    if (!origins) {
        // Default origins based on environment
        return process.env.NODE_ENV === 'production'
            ? ['https://mimosamessenger.com', 'https://services.mimosamessenger.com']
            : ['http://localhost:3000', 'http://localhost:3001', 'http://localhost:3002'];
    }
    return origins.split(',').map(origin => origin.trim());
};

module.exports = {
pause: true,
port: process.env.PORT || 3000,
serverType: process.env.SERVER_TYPE || 'services', // 'services' or 'app'
serverDomain: process.env.SERVER_DOMAIN || 'localhost',
mimosaUrl: process.env.MIMOSA_URL || 'https://mimosamessenger.com',
servicesUrl: process.env.SERVICES_URL || 'https://services.mimosamessenger.com',
corsOrigins: parseCorsOrigins(),
dev: {
    mode: process.env.NODE_ENV !== 'production',
    testUrl: {
        Unipile: process.env.DEV_TEST_API_URL || 'http://localhost:30001',
    },
    timeOutOverride: false,
},
production: process.env.NODE_ENV === 'production',
pg: {
    joinTables: ["post_files"],
    noTimestampTables: ["Workspace", "MediaAccount", "Cursor"],
    config: {
        host: process.env.DB_HOST,
        port: process.env.DB_PORT || 5432,
        database: process.env.DB_NAME,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        max: process.env.PG_MAX_CONNECTIONS || 20,
        idleTimeoutMillis: process.env.PG_IDLE_TIMEOUT || 30000,
        connectionTimeoutMillis: process.env.PG_CONNECTION_TIMEOUT || 2000,
        maxUses: process.env.PG_MAX_CLIENT_USES || 7500,
        application_name: 'mimosa_service',
        ssl: process.env.DB_SSL === 'true' ? {
            rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false'
        } : false,
    },
    
},
sqlite3_options: {
    cacheSize: -2000,
    mmapSize: 30000000000,
    busyTimeout: 10000,
    verbose: false
},
nodemailer: {
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: process.env.SMTP_PORT || 587,
    secure: false, // true for 465, false for other ports
    auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS
    }
},
winston: {
    logDir: './logs',
    maxSize: '20m',
    maxFiles: '7d',
    email: {
        enabled: true,
        to: process.env.ERROR_EMAIL_TO,
        from: process.env.ERROR_EMAIL_FROM,
        subject: 'Application Error Alert'
    },
    //update with mimosa-next endpoints
    api: {
        errorEndpoint: process.env.ERROR_API_ENDPOINT,
        warningEndpoint: process.env.WARNING_API_ENDPOINT,
        apiKey: process.env.API_NOTIFICATION_KEY,
        timeout: 5000
    }
},
aws: {
    s3Bucket:{
        accessKeyId: process.env.AWS_ACCESS_KEY|| "",
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || "",
        bucketRegion: process.env.AWS_REGION,
        bucketName: process.env.AWS_S3_BUCKET_NAME || "",
    }
},

tranch: {
    startTime: "08:00",
    endTime: "19:00",
    startRange: 75, // wider variance: ±75 min window around startTime
    maxCount: 5,
    maxLength: 150, //minutes
    sleepLengthMin:  60 * 60 * 1000, //milliseconds
    sleepLengthMax: 180 * 60 * 1000, //milliseconds
    shortSleepLengthMin: 1 * 60 * 1000, //milliseconds
    shortSleepLengthMax: 5 * 60 * 1000, //milliseconds
    weekendChance: 0.08, // 8% chance of light Saturday session
    weekendMaxPercent: 0.15, // use at most 15% of daily limit on weekends
    fridayMaxMultiplier: 1.5, // cap Friday catch-up at 1.5x daily limit
    earlyExitThreshold: 0.80, // consider early exit after 80% of tranch done
    earlyExitChance: 0.12, // 12% chance of ending tranch early once threshold reached
},

unipile: {
    apiKey: process.env.UNIPILE_API_KEY || '',
    dns: process.env.UNIPILE_DNS || 'api.unipile.com',
    port: 30001
},

APIs: [ 
    {label: "LINKEDIN_GET-SEARCH-PARAMS", limit_day: 100, limit_week: 500, premium: false, week_constraints: false, day_constraints: false,delay_min: 1000, delay_max: 5000, }, 
    {label: "LINKEDIN_CREATE_POST", limit_day: 1, limit_week: 5, premium: false, week_constraints: false, day_constraints: false,delay_min: 300000, delay_max: 600000, },
    {label: "LINKEDIN_CLASSIC_PEOPLE_SEARCH", results_limit: 20, limit_day: 1000, limit_week: 5000, premium: false, week_constraints: false, day_constraints: true, delay_min: 60000, delay_max: 120000, special: true },
    {label: "LINKEDIN_INVITE_CLASSIC", limit_day: 3, limit_week: 15, premium: false, week_constraints: false, day_constraints: true, delay_min: 1800000, delay_max: 3000000, special: false,  },
    
    {label: "LINKEDIN_SALES_NAVIGATOR_SEARCH", limit_day: 2500, limit_week: 12500, premium: true, week_constraints: false, day_constraints: true, delay_min: 60000, delay_max: 120000, special: true },
    {label: "LINKEDIN_SALES_NAVIGATOR_MESSAGE", limit_day: 80, limit_week: 200, premium: true, week_constraints: true, day_constraints: true, delay_min: 180000, delay_max: 300000, special: false },

    {label: "LINKEDIN_GET_SENT_INVITES", limit_day: 80, limit_week: 80, premium: false, week_constraints: false, day_constraints: true, delay_min: 10000, delay_max: 20000 },
    {label: "LINKEDIN_GET_OWN_PROFILE", limit_day: 100, limit_week: 100, premium: false, week_constraints: false, day_constraints: true, delay_min: 10000, delay_max: 20000 },
    {label: "LINKEDIN_GET_PROFILE_BY_IDENTIFIER", limit_day: 100, limit_week: 100, premium: false, week_constraints: false, day_constraints: true, delay_min: 15000, delay_max: 30000 },
    {label: "INVITE_CLEANUP", limit_day: 75, limit_week: 200, premium: false, week_constraints: true, day_constraints: true, delay_min: 30000, delay_max: 45000 },
    {label: "LINKEDIN_GET_RECEIVED_INVITES", limit_day: 80, limit_week: 80, premium: false, week_constraints: false, day_constraints: true, delay_min: 10000, delay_max: 20000},

    {label: "TEST_ACTION", limit_day: 100, limit_week: 100, premium: false, week_constraints: false, day_constraints: false, delay_min: 10000, delay_max: 20000, },

    {label: "CONTENT_COACH_POST_SEARCH", limit_day: 10, limit_week: 100, premium: false, week_constraints: false, day_constraints: true, delay_min: 60000, delay_max: 120000, special: true },
    {label: "CONTENT_COACH_COMMENT", limit_day: 20, limit_week: 100, premium: false, week_constraints: true, day_constraints: true, delay_min: 180000, delay_max: 300000, special: false },
    {label: "LINKEDIN_INVITE_SALES_NAVIGATOR", limit_day: 80, limit_week: 200, premium: true, week_constraints: true, day_constraints: true, delay_min: 180000, delay_max: 300000, special: false },

    ]

};