// ─── Default Routing Rules ──────────────────────────────────────
// Data-driven configuration mapping files to checkpoints.
// A file matches a rule on the words in its path (pathTerms, pathPatterns)
// or on its code with comments removed (contentPatterns). See types.ts for
// how path terms match.
//
// Content patterns look for concrete signals: API calls, library names,
// assignments of literal values to secret-named variables. Never bare words
// such as "key", "env" or "config", which appear in almost every file and
// would make every checkpoint run on every scan.
//
// Each pattern runs over a whole file, so open-ended repeats inside one are
// capped ({0,200} rather than *): an uncapped one took up to 30 seconds on a
// 200,000-character line built to trip it. The caps sit far above anything
// real code has between the parts they join.
//
// To add a checkpoint's routing, add a RoutingRule. The router never changes.

import type { RoutingRule } from "./types.ts";

/** Files that declare dependencies or build steps. */
const DEPENDENCY_FILES =
  /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|deno\.jsonc?|import_map\.json|requirements[^/]*\.txt|pipfile(\.lock)?|pyproject\.toml|poetry\.lock|gemfile(\.lock)?|composer\.(json|lock)|build\.gradle(\.kts)?|pom\.xml|go\.(mod|sum)|cargo\.(toml|lock)|\.npmrc)$/;

/** CI pipelines: they run code and hold secrets. */
const CI_FILES = /(^|\/)(\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.yml|bitbucket-pipelines\.yml|azure-pipelines\.yml|\.circleci\/config\.yml)$/;

/** Deployment and server configuration. */
const DEPLOY_CONFIG_FILES =
  /(^|\/)(dockerfile[^/]*|docker-compose[^/]*\.ya?ml|compose\.ya?ml|nginx[^/]*\.conf|\.htaccess|vercel\.json|netlify\.toml|firebase\.json|firestore\.rules|storage\.rules|database\.rules\.json|app\.yaml|fly\.toml|render\.yaml|serverless\.ya?ml|[^/]+\.tf|supabase\/config\.toml|(next|nuxt|vite|astro|svelte|remix)\.config\.[a-z]+)$/;

/** Supabase SQL: row-level security policies decide who can read and write data. */
const SUPABASE_SQL = /(^|\/)supabase\/.*\.sql$/;

/** Code that defines a request handler: anyone on the internet can call it. */
const ROUTE_HANDLER_PATTERNS: RegExp[] = [
  /\b(app|router|server|api|route)\.(get|post|put|patch|delete|all)\s*\(/,
  /\bexport\s+(async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/,
  /\bexport\s+(const|async\s+function|function)\s+(loader|action)\b/,
  /\b(Deno\.serve|serve)\s*\(\s*async/,
  /@(app|router|bp|blueprint)\.(get|post|put|patch|delete|route)\s*\(/,
  /['"]use server['"]/,
  /\bexport\s+default\s+(async\s+)?function\s+handler\b/,
  /\b(NextApiRequest|NextRequest|APIGatewayProxyEvent|HttpRequest)\b/,
  /@(Get|Post|Put|Patch|Delete|Controller)\s*\(/,
];

export const DEFAULT_ROUTING_RULES: RoutingRule[] = [
  {
    name: "Authentication",
    pathTerms: [
      "auth", "auth*", "!author*", "authenticat*", "login", "logout", "signin", "signup", "signout",
      "register", "password", "passwd", "credential", "oauth*", "passport", "sso", "saml", "oidc",
      "mfa", "2fa", "totp", "otp", "nextauth", "clerk", "forgot", "magiclink", "=reset",
    ],
    contentPatterns: [
      /\b(bcrypt|bcryptjs|argon2|passport|next-auth|NextAuth|@clerk\/|firebase\/auth|lucia|better-auth|@auth\/)\b/,
      /\bauth\.(sign(In|Up|Out)\w*|verifyOtp|resetPasswordForEmail|updateUser|admin|exchangeCodeForSession)\b/,
      /\b(signIn|signUp|signOut|logIn|logOut|authenticate|verifyPassword|checkPassword|comparePassword|hashPassword|resetPassword|forgotPassword|sendMagicLink|verifyOtp|verifyEmail)\w*\s*\(/,
      /\bpassword\b/i,
      /\b(getServerSession|currentUser|getAuth|onAuthStateChanged|useSession|requireAuth|isAuthenticated|ensureAuthenticated)\b/,
      /\b(totp|otp|mfa|2fa|one[_-]?time[_-]?(code|password))\b/i,
      /\b(express-session|cookie-session|iron-session)\b/,
      /(reset|verification|verify|invite|magic|otp)_?\w*tokens?\b/i,
      /[?&](token|access_token|jwt|session|password|api_key)=/i,
      /\breq\.session\b|\b(logout|logOut|signOut|clearCookie)\b/,
      /\b(oauth|client_secret|code_verifier|redirect_uri|authorization_code)\b/i,
      /\b(bypass|disable|skip|ignore)\w*(Auth|TwoFactor|2fa|Mfa|Csrf|Verification|Validation|Security|Ssl|Tls|Login)\b/i,
      /['"`]\/(api\/)?(auth|login|signin|sign-in|signup|sign-up|register|logout|reset-password|forgot-password)\b/i,
    ],
    checkpointIds: ["SEC-AUTH-001"],
  },
  {
    name: "Authorization",
    pathTerms: [
      "polic*", "permission", "acl", "=role", "=roles", "guard", "middleware", "authoriz*",
      "rbac", "abac", "admin", "owner*", "tenant*", "rls", "=access", "access-control", "=team", "=teams",
    ],
    pathPatterns: [SUPABASE_SQL, /(^|\/)(firestore|storage)\.rules$/],
    contentPatterns: [
      /\breq\.(params|query|body|user)\b/,
      /\b(request|req)\.(json|formData)\s*\(/,
      /\b(is_?admin|isOwner|isMember|hasRole|hasPermission|checkPermission|checkAccess|authorize|requireRole|requireAdmin|canAccess|canEdit|canDelete|canView|ensureOwner)\b/,
      /\brole\s*(===?|!==?|in)\s*/i,
      /\b(user|account|tenant|org|organization|owner|team|workspace|customer)_?id\b/i,
      /\.from\(\s*['"`]\w+['"`]\s*\)\s*\.(select|update|delete|insert|upsert)\s*\(/,
      /\b(service_role|serviceRole|SERVICE_ROLE)\b/,
      /\b(create\s+policy|enable\s+row\s+level\s+security|security\s+definer|alter\s+policy|grant\s+(all|select|insert|update|delete))\b/i,
      /\ballow\s+(read|write|create|update|delete|get|list)\b/,
      /\b(findById|findByIdAndUpdate|findByIdAndDelete|findUnique|findFirst|deleteMany|updateMany|findOneAndUpdate|findOneAndDelete)\s*\(/,
      /\b(delete|update|get|create|remove|edit)(User|Users|Account|Accounts|Order|Orders|Invoice|Profile|Post|Comment|Document|Project|Member|Tenant|Subscription)\b/,
      /\b(userService|accountService|adminService)\./i,
      /\b(processPayment|paymentGateway|chargeUser|issueRefund|createRefund|createPayout)\b/,
      /\bstripe\.\w+\.(create|update|del|cancel)\s*\(/,
      /(\.\.\.\s*(req\.body|body|input|data)\b|Object\.assign\([^)]*(req\.body|body|input))/,
      /\b(admin|superuser)\b/i,
      /['"`]\/[\w\-/]*:(id|userId|accountId|orgId)\b/,
    ],
    checkpointIds: ["SEC-AUTHZ-001"],
  },
  {
    // Request handlers take input from strangers: every one needs access checks and
    // validation. Repository scans only: a pasted route is routed on what it does.
    name: "Request Handlers",
    repoOnly: true,
    pathTerms: [
      "api", "=routes", "=route", "=router", "controller*", "handler*", "=server", "endpoint*",
      "=functions", "=actions", "webhook*", "resolver*", "graphql", "trpc",
    ],
    contentPatterns: ROUTE_HANDLER_PATTERNS,
    checkpointIds: ["SEC-AUTHZ-001", "SEC-INPUT-001"],
  },
  {
    name: "Input Validation",
    pathTerms: [
      "validat*", "sanitiz*", "=schema", "=schemas", "zod", "joi", "yup", "ajv", "parser", "deserializ*",
      "sql", "=query", "=queries", "=db", "database", "search", "graphql",
    ],
    pathPatterns: [SUPABASE_SQL],
    contentPatterns: [
      /\b(select\s[\w*.,\s]{1,2000}?\sfrom|insert\s+into|update\s+\w+\s+set|delete\s+from)\b/i,
      /\.(query|execute|raw|\$queryRaw|\$executeRaw|\$queryRawUnsafe|\$executeRawUnsafe|rpc)\s*\(/,
      /\b(knex\.raw|sequelize\.query|db\.(query|exec|run|all|get|prepare)|cursor\.execute|connection\.query|pool\.query)\s*\(/,
      /\b(exec|execSync|spawn|spawnSync|execFile|execFileSync|fork)\s*\(/,
      /\b(child_process|subprocess|os\.system|shell\s*=\s*True|Runtime\.getRuntime)\b/,
      /\beval\s*\(|\bnew\s+Function\s*\(|\bvm\.run\w*\s*\(|\bexecScript\b/,
      /\b(pickle\.loads?|yaml\.load|yaml\.unsafe_load|unserialize|marshal\.loads|ObjectInputStream)\b/,
      /(__proto__|constructor\.prototype|\b_\.merge\b|\blodash\.merge\b|\bdeepmerge\b|\bmergeDeep\b)/,
      /\b(xml2js|DOMParser|libxmljs|parseXml|XMLParser|lxml|etree|SAXParser|DocumentBuilder)\b/,
      /\bnew\s+RegExp\s*\(/,
      /\b(express\.(json|urlencoded|raw|text)|bodyParser\.\w+|body-parser)\b/,
      /\b(isValid|validate|sanitize|escape)\w*\s*\(/,
      /\b(multer|busboy|formidable|req\.files?|mimetype|originalname|fileFilter)\b/,
      /`\s*<(!doctype|html|body|div|p|a|img|span|h[1-6]|table|ul|li|form)\b[\s\S]{0,400}\$\{/i,
      /\$(where|regex|ne|gt|lt|expr)\b/,
      /\b(searchParams|formData)\.get\s*\(/,
      /\b(request\.(args|form|get_json|values|data)|req\.(params|query|body))\b/,
      /\b(z\.object|z\.string|Joi\.object|yup\.object|ajv\.compile|safeParse|validationResult|class-validator)\b/,
      /\b(fetch|axios(\.\w+)?|got|http\.get|https\.get|requests\.(get|post)|urllib\.request\.urlopen)\s*\(\s*(req\.|request\.|params\.|query\.|body\.|input|userUrl|targetUrl|url\b)/,
    ],
    checkpointIds: ["SEC-INPUT-001"],
  },
  {
    name: "Secrets Management",
    pathTerms: ["env", "secret*", "credential", "apikey*", "vault", "keystore", "keyring", "=keys", "=key"],
    pathPatterns: [CI_FILES, /(^|\/)(\.npmrc|config\/(keys|secrets|credentials)[^/]*)$/],
    contentPatterns: [
      // A literal value assigned to a secret-named variable: apiKey = "abc123..."
      /(secret|token|passw(or)?d|pwd|api[_-]?key|private[_-]?key|access[_-]?key|client[_-]?secret|auth[_-]?key|credentials?|webhook[_-]?secret|signing[_-]?key)\w{0,200}['"]?\s*[:=]\s*['"`][^'"`\s]{8,}/i,
      // Well-known key formats
      /\b(sk_live_|sk_test_|rk_live_|whsec_|AKIA[0-9A-Z]{12}|ghp_|gho_|github_pat_|glpat-|xox[bpas]-|AIza[0-9A-Za-z_-]{20}|sk-[A-Za-z0-9_-]{20}|sk-ant-|SG\.[\w-]{16})/,
      /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
      /\b([A-Z][A-Z0-9_]*_)?(KEY|SECRET|TOKEN|PASSWORD)\s*=\s*['"`][^'"`\s]{8,}/,
      /\beyJhbGciOi[\w-]{10,}/,
      // A secret given to browser code
      /\b(NEXT_PUBLIC|VITE|REACT_APP|EXPO_PUBLIC|NUXT_PUBLIC|PUBLIC)_\w*(SECRET|PRIVATE|SERVICE_ROLE|PASSWORD|TOKEN|API_KEY)\b/,
      /\b(service_role|serviceRole|SERVICE_ROLE_KEY)\b/,
      // An environment variable with a hard-coded fallback
      /(process\.env\.\w+|process\.env\[[^\]]+\]|Deno\.env\.get\([^)]*\)|import\.meta\.env\.\w+|os\.environ\.get\([^)]*\)|os\.getenv\([^)]*\))\s*(\|\||\?\?|\bor\b|,)\s*['"`][^'"`\s]{6,}/,
      // Secrets printed to logs or sent back in a response
      /\b(console\.(log|info|debug|warn|error)|print|logger\.\w+|res\.(json|send))\s*\([^)\n]{0,1000}(secret|token|password|api_?key|private_?key|process\.env|Deno\.env|headers|authorization|cookie|uri\b|connection_?string|database_url|dsn|credentials?)/i,
      // The whole environment handed around (sent, logged, stored)
      /\bprocess\.env\b(?![.\[])/,
      // Signing secrets, database credentials, OAuth clients
      /\bjwt\.(sign|verify)\s*\(/,
      /\b(new\s+(Client|Pool|Sequelize|PrismaClient|MongoClient)\s*\(|createConnection|createPool|connectionString|DATABASE_URL|mongoose\.connect)\b/,
      /\b(user|username)\s*:\s*['"](root|postgres|admin|sa)['"]/,
      /\b(client_?secret|clientSecret|client_?id|clientId)\b/,
      // A secret written to disk, a cache or browser storage
      /\.(set|setex|hset|setItem|put|write\w*|append\w*)\s*\([^)\n]*(secret|password|token|credential|api_?key|config)/i,
      /\b(password_?hash|passwordHash|hashed_?password|reset_?token)\b/i,
      /\bselect\s+\*\s+from\s+["'`]?(users|accounts|profiles)\b/i,
      /\b(secretsmanager|SecretManagerServiceClient|vault\.read|keytar)\b/i,
      /\$\{\{\s*secrets\.\w+/,
    ],
    checkpointIds: ["SEC-SECRET-001"],
  },
  {
    name: "Session & JWT",
    pathTerms: ["session", "jwt", "jsonwebtoken", "jose", "cookie", "=token", "=tokens", "refresh", "csrf", "xsrf"],
    contentPatterns: [
      /\b(jwt|jsonwebtoken|jose|jwt_decode|jwtDecode|jwtVerify|SignJWT|PyJWT)\b/,
      /\b(express-session|cookie-session|iron-session|getIronSession|next-auth\/jwt|getToken)\b/,
      /\b(req\.session|request\.session|session\s*\(\s*\{|session\.(destroy|regenerate|save)\s*\()/,
      /\b(res\.cookie|res\.clearCookie|cookies\(\)\.(set|delete)|document\.cookie|setCookie|set_cookie|response\.cookies)\b/,
      /['"]set-cookie['"]/i,
      /\b(httpOnly|sameSite|expiresIn|maxAge)\b/i,
      /\b(localStorage|sessionStorage)\.(setItem|getItem)\([^)\n]*(token|jwt|session|auth)/i,
      /\b(access|refresh|id|bearer)_?tokens?\b/i,
      /(verify|validate|decode|refresh|rotate|revoke)\w*Tokens?\b/i,
      /\b(resetPassword|changePassword|updatePassword|logout|logOut|signOut|revokeSessions?)\b/,
      /\b\w*auth\.verify\s*\(|\bverify\s*\(\s*token\b/i,
      /\b(csrf|xsrf)\b/i,
      /session_?(id|token)s?\b/i,
    ],
    checkpointIds: ["SEC-SESSION-001"],
  },
  {
    name: "Cryptography",
    pathTerms: [
      "crypto*", "encrypt*", "decrypt*", "hash", "hash*", "cipher*", "hmac", "bcrypt", "scrypt", "argon*",
      "pbkdf*", "aes", "rsa", "tls", "ssl", "cert*", "x509", "pem", "pkcs*", "random", "signature*", "kms",
    ],
    contentPatterns: [
      /\b(createHash|createHmac|createCipheriv|createDecipheriv|createCipher|createDecipher|createSign|createVerify|generateKeyPair|randomBytes|randomInt|pbkdf2|pbkdf2Sync|scrypt|scryptSync|timingSafeEqual)\b/,
      /\b(crypto\.subtle|crypto\.getRandomValues|crypto\.randomUUID|require\(['"](node:)?crypto['"]\)|from\s+['"](node:)?crypto['"])/,
      /\b(bcrypt|argon2|hashlib|hmac|Fernet|cryptography\.hazmat|PyCrypto|Cryptodome|CryptoJS|crypto-js|tweetnacl|libsodium|node-forge|jsrsasign)\b/,
      /\b(md5|sha1|sha-1|sha256|sha512|des|3des|rc4|ecb|aes-\d+|aes|rsa|ecdsa|ed25519)\b/i,
      /\b(encrypt|decrypt|encryption|decryption|cipher|ciphertext|plaintext)\w*\b/i,
      /\b(salt|nonce|initialization[_ ]vector)\b/i,
      /((token|secret|password|otp|salt|nonce|reset|invite|api_?key|session|code)[\s\S]{0,120}Math\.random|Math\.random\(\)[^\n]{0,40}(token|secret|password|otp|salt|nonce|session))/i,
      /\bMath\.random\(\)\.toString\(\s*36\s*\)/,
      /(token|secret|nonce|otp|code)\w{0,200}\s*=\s*[^\n]{0,60}(Date\.now\(\)|new\s+Date\(\)\.getTime\(\)|uuid\.v1|uuidv1)/i,
      /(reset|verification|verify|invite|magic|otp|api)_?\w{0,200}tokens?\b/i,
      /\b(rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED|verify\s*=\s*False|InsecureSkipVerify|CERT_NONE|checkServerIdentity)\b/,
    ],
    checkpointIds: ["SEC-CRYPTO-001"],
  },
  {
    name: "Security Configuration",
    pathTerms: [
      "dockerfile*", "docker", "compose", "nginx", "apache", "htaccess", "terraform", "k8s", "kubernetes",
      "helm", "cloudformation", "serverless", "cdk", "cors", "csp", "helmet", "=headers", "vercel", "netlify",
      "firebase", "firestore", "middleware", "=config", "=settings", "=server",
    ],
    pathPatterns: [DEPLOY_CONFIG_FILES, CI_FILES, /\.(ya?ml|toml|conf|tf)$/],
    contentPatterns: [
      /\b(helmet|cors)\s*\(/,
      /\bAccess-Control-Allow-(Origin|Credentials|Headers|Methods)\b/i,
      /\borigin\s*:\s*(['"`]\*['"`]|true)/,
      /\b(Content-Security-Policy|X-Frame-Options|Strict-Transport-Security|X-Content-Type-Options|Referrer-Policy|Permissions-Policy|X-XSS-Protection|x-powered-by)\b/i,
      /\b(debug|DEBUG)\s*[:=]\s*(true|True|1)\b/,
      /\b(app\.run\([^)]*debug\s*=\s*True|FLASK_DEBUG|DJANGO_DEBUG|ALLOWED_HOSTS|SECURE_SSL_REDIRECT|SESSION_COOKIE_SECURE)\b/,
      /\b(express\(\)|new\s+Hono\s*\(|Fastify\s*\(|Flask\s*\(__name__|FastAPI\s*\(|http\.createServer|https\.createServer|tls\.createServer|Deno\.serve)/,
      /\b(rateLimit|express-rate-limit|slowDown|rate_limit|RateLimiter|throttle)\b/,
      /\b(err|error)\.stack\b|\bstack\s*:\s*(err|error)/,
      /\b(rejectUnauthorized|NODE_TLS_REJECT_UNAUTHORIZED|trust\s*proxy|secure\s*:\s*(true|false))\b/,
      /^FROM\s+\S+[\s\S]{0,2000}?^(RUN|CMD|ENTRYPOINT|USER|EXPOSE)\s/m,
      /\b(privileged\s*:\s*true|allowPrivilegeEscalation|hostNetwork|0\.0\.0\.0)\b/,
      /\bheaders\s*\(\s*\)\s*\{|\basync\s+headers\s*\(/,
      /['"`]http:\/\/(?!localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|www\.w3\.org|schemas\.|schema\.org|json-schema\.org)/,
      /['"`][^'"`\s]*\/(debug|_debug|diagnostics?|actuator|phpinfo|__env|env-check)\b/i,
      /\bprocess\.env\b(?![.\[])/,
      /\bcsrf\w*/i,
      /\b(bypass|disable|skip|ignore)\w*(Auth|TwoFactor|2fa|Mfa|Csrf|Verification|Validation|Security|Ssl|Tls|Login)\b/i,
    ],
    checkpointIds: ["SEC-CONFIG-001"],
  },
  {
    name: "Cross-Site Scripting (XSS)",
    pathTerms: ["template*", "render*", "markdown", "editor", "wysiwyg", "=html", "richtext", "mdx", "preview", "embed*", "=views", "=view"],
    pathPatterns: [/\.(html?|vue|svelte|ejs|hbs|handlebars|pug|jade|erb|twig|liquid|njk|mustache|php|cshtml)$/],
    contentPatterns: [
      /\b(dangerouslySetInnerHTML|insertAdjacentHTML|bypassSecurityTrust\w*|html_safe|mark_safe|render_template_string|Markup|trustAsHtml)\b/,
      /\.(innerHTML|outerHTML)\s*\+?=/,
      /\bdocument\.write(ln)?\s*\(/,
      /\bv-html\b|\{@html\b|\[innerHTML\]|<%-|\{\{\{|\|\s*safe\b|(?<![.\w])raw\s*\(/,
      /\.(send|write|end)\s*\(\s*(['"`]\s*<|html\b)/i,
      /\$\([^)]*\)\.(html|append|prepend|after|before)\s*\(/,
      /\b(marked|markdown-it|showdown|remark-html|rehype-raw|DOMPurify|sanitize-html|xss|he\.decode)\b/,
      /\bhref\s*=\s*\{[^}]*(url|link|href|website|redirect)/i,
      /\bjavascript\s*:/i,
      /\b(window\.location|location\.href|location\.assign|location\.replace)\s*(=|\()/,
      /\b(autoescape\s*[:=]\s*(false|False)|escape\s*:\s*false|escapeHtml|escape_html)\b/,
      /\bsrcdoc\b|\bnew\s+DOMParser\b|\bcreateContextualFragment\b/,
      /`\s*<(!doctype|html|head|body|script|div|p|a|img|span|h[1-6]|table|tr|td|ul|li|form|iframe|style)\b/i,
      /<script\b[^>]*>[\s\S]{0,300}\$\{/i,
      /\b(Content-Security-Policy|unsafe-inline|unsafe-eval)\b/i,
      /\bon[a-z]+\s*=\s*("[^"\n]*|'[^'\n]*)(\{\{|\$\{|<%)/i,
      /^\s*[\w.#-]+(\([^)\n]*\))?\s*!=\s/m,
    ],
    checkpointIds: ["SEC-XSS-001"],
  },
  {
    name: "File & Path Security",
    pathTerms: [
      "upload*", "download*", "=file", "=files", "storage", "blob", "attachment*", "media", "multer",
      "busboy", "formidable", "=fs", "filesystem", "archive", "unzip", "extract*", "=static", "avatar*", "export*",
    ],
    contentPatterns: [
      /\b(fs|fsp|fs\.promises|fsPromises)\.(readFile|writeFile|createReadStream|createWriteStream|unlink|rm|rmdir|readdir|mkdir|copyFile|rename|appendFile|access|stat|lstat|open|symlink|readlink|realpath)\w*\s*\(/,
      /\b(require\(['"](node:)?fs(\/promises)?['"]\)|from\s+['"](node:)?fs(\/promises)?['"])/,
      /\bDeno\.(readFile|writeFile|readTextFile|writeTextFile|open|remove|readDir|mkdir)\b/,
      /\bopen\s*\([^)\n]*,\s*['"][rwab+]{1,3}['"]/,
      /\b(send_file|send_from_directory|sendFile|res\.download|express\.static|serveStatic|FileResponse|StreamingResponse)\b/,
      /\bpath\.(join|resolve|normalize)\s*\([^)\n]*(req\.|params|query|body|filename|fileName|name|input)/i,
      /\b(multer|busboy|formidable|multipart|UploadFile|FileStorage)\b/,
      /\b(storage\.from|\.upload\s*\(|getSignedUrl|createSignedUrl|createSignedUploadUrl|putObject|getObject|PutObjectCommand|GetObjectCommand|uploadBytes|getDownloadURL)\b/,
      /\b(adm-zip|unzipper|yauzl|tar\.x|tar\.extract|zipfile|tarfile|extractall|decompress)\b/,
      /\b(content-disposition|mimetype|mime_type|originalname|originalFilename)\b/i,
      /['"`]\.\.(\/|\\)?['"`]/,
    ],
    checkpointIds: ["SEC-FILE-001"],
  },
  {
    name: "Supply Chain & Dependencies",
    pathTerms: ["shrinkwrap", "renovate", "dependabot"],
    pathPatterns: [DEPENDENCY_FILES, CI_FILES, /(^|\/)dockerfile[^/]*$/],
    contentPatterns: [
      /"(dependencies|devDependencies|peerDependencies|optionalDependencies)"\s*:/,
      /"(postinstall|preinstall|install|prepare)"\s*:/,
      /<script[^>]+src\s*=\s*['"](https?:)?\/\//i,
      /\bimport\s[^\n]*from\s+['"]https?:\/\//,
      /\b(esm\.sh|cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|cdn\.skypack\.dev)\b/,
      /\b(curl|wget)\b[^\n|]{0,2000}\|\s*(sudo\s+)?(sh|bash)\b/,
      /\b(npm|pnpm|yarn|pip|pip3|gem|go)\s+(install|add|get)\b/,
      /\buses\s*:\s*[\w.-]+\/[\w.-]+@/,
      /\b(require|import)\s*\(\s*[^'"`\s)]/,
      /\b(__import__|importlib\.import_module)\s*\(/,
      /\bintegrity\s*=/,
      /\b(strict-ssl\s*=\s*false|registry\s*=\s*http:|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|package-ecosystem|open-pull-requests-limit|dependabot|renovate)\b/,
      /\b(mavenCentral|implementation\s+['"][\w.-]+:[\w.-]+:|maven\s*\{\s*url)/,
    ],
    checkpointIds: ["SEC-SUPPLY-001"],
  },
  // ─── Hand-offs ────────────────────────────────────────────────
  // Each check prompt lists topics it leaves to another check ("not in scope
  // here, owned by X"). These rules make sure X runs whenever that topic shows
  // up, so a hand-off never becomes a blind spot.
  {
    // Authorization leaves "no login check at all" to Authentication.
    // Repository scans only, like "Request Handlers": a pasted route is routed on what it does.
    name: "Hand-off: request handlers need a login check",
    repoOnly: true,
    contentPatterns: ROUTE_HANDLER_PATTERNS,
    checkpointIds: ["SEC-AUTH-001"],
  },
  {
    // Authentication leaves password hashing and timing-safe comparison to Cryptography.
    // Also a password matched inside a database query (WHERE password = ?), or saved with
    // INSERT / an ORM create: whether it is hashed first is Cryptography's to judge.
    name: "Hand-off: password comparison",
    contentPatterns: [
      /\bpassw(or)?d\w*\s*(===?|!==?)\s*\S|(===?|!==?)\s*[\w.]*passw(or)?d\b/i,
      /\bpassw(or)?d\w*\s*=\s*(['"`]?\s*\$\{|['"`]?\s*['"`]?\s*\+|\?|\$\d+|:\w+|@\w+|%s)/i,
      /\bINSERT\s+INTO\s+[\w."`]+\s*\([^)]*\bpassw(or)?d\w*\b/i,
      /\.(create|insert|insertOne|insertMany|save|upsert|update|updateOne)\s*\(\s*\{[^}]*\bpassw(or)?d\b/i,
    ],
    checkpointIds: ["SEC-CRYPTO-001"],
  },
  {
    // Cryptography leaves hard-coded keys to Secrets Management.
    name: "Hand-off: literal key in a crypto call",
    contentPatterns: [
      /\b(createCipheriv|createDecipheriv|createHmac|createSign|importKey|HMAC|AES\.(encrypt|decrypt))\s*\([^)\n]{0,1000}['"`][^'"`\s]{16,}['"`]/,
    ],
    checkpointIds: ["SEC-SECRET-001"],
  },
];
