import { db } from "./db";
import { apps } from "./schema";
import { eq, and, ne } from "drizzle-orm";
import { WORKER_AUTH_MIDDLEWARE } from "./worker-auth-middleware";
import { BSF_AUTH_SDK } from "./bsf-auth-sdk";

const CF_API = "https://api.cloudflare.com/client/v4";

function cfHeaders() {
  return {
    Authorization: `Bearer ${process.env.CF_API_TOKEN}`,
    "Content-Type": "application/json",
  };
}

function accountUrl(path: string) {
  return `${CF_API}/accounts/${process.env.CF_ACCOUNT_ID}${path}`;
}

type AppFiles = Record<string, string>;

type DeployResult = {
  url: string;
  d1Id: string;
  scriptName: string;
};

/**
 * Deploy an app to Cloudflare Workers + D1.
 * Files are embedded directly in the worker script (no CF Assets).
 * This ensures the worker controls content-type headers.
 */
export async function deployApp(
  appId: string,
  appFiles: AppFiles,
  existingCfD1Id: string | null,
  existingScriptName: string | null,
): Promise<DeployResult> {
  const scriptName = existingScriptName || `bsf-app-${appId.slice(0, 8)}`;

  // Step 1: Create D1 database (if needed)
  let d1Id = existingCfD1Id;
  if (!d1Id) {
    d1Id = await createD1Database(scriptName);
  }

  // Step 2: Run schema.sql on D1 (if present)
  const schemaSql = appFiles["schema.sql"];
  if (schemaSql) {
    await runD1Query(d1Id, schemaSql);
  }

  // Step 3: Build worker with all files embedded inline
  const workerCode = buildInlineWorker(appFiles, d1Id);

  // Step 4: Deploy Worker script with D1 binding only (no Assets)
  await deployWorkerScript(scriptName, workerCode, d1Id);

  // Step 5: Enable workers.dev subdomain
  await enableWorkersDevSubdomain(scriptName);

  // Step 6: Get the subdomain
  const subdomain = await getWorkersSubdomain();
  const url = `https://${scriptName}.${subdomain}.workers.dev`;

  return { url, d1Id, scriptName };
}

/**
 * Build a worker script with all files embedded as a lookup map.
 * The worker serves files with correct Content-Type based on extension.
 * If a worker.js file is present, it handles /api/* routes with D1 access.
 * Auth middleware is always injected: /api/auth/* routes + AUTH_USER resolution.
 */
function buildInlineWorker(files: AppFiles, _d1Id?: string): string {
  // Separate worker.js (user backend) from static files
  const userWorkerCode = files["worker.js"] || files["/worker.js"];
  const staticFiles: AppFiles = {};
  for (const [path, content] of Object.entries(files)) {
    if (path !== "worker.js" && path !== "/worker.js" && path !== "schema.sql") {
      const key = path.startsWith("/") ? path : `/${path}`;
      // Inject auth SDK into index.html
      if (key === "/index.html") {
        const sdkScript = `<script>${BSF_AUTH_SDK}</script>`;
        const injected = content.replace(
          /<\/head>/i,
          `${sdkScript}\n</head>`,
        );
        staticFiles[key] = injected.includes(sdkScript) ? injected : sdkScript + content;
      } else {
        staticFiles[key] = content;
      }
    }
  }

  const entries: string[] = [];
  for (const [key, content] of Object.entries(staticFiles)) {
    entries.push(`${JSON.stringify(key)}:${JSON.stringify(content)}`);
  }
  const filesMap = `const F={${entries.join(",")}};`;

  const mimeMap = `const M={'.html':'text/html;charset=utf-8','.css':'text/css;charset=utf-8','.js':'text/javascript;charset=utf-8','.json':'application/json;charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.gif':'image/gif','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2','.txt':'text/plain;charset=utf-8','.xml':'text/xml;charset=utf-8'};`;

  const mimeHelper = `function mt(p){const i=p.lastIndexOf('.');return i>0?M[p.slice(i)]||'application/octet-stream':'text/html;charset=utf-8';}`;

  const staticHandler = `function serveStatic(r){const u=new URL(r.url);let p=u.pathname;if(p==='/')p='/index.html';let c=F[p];if(!c&&!p.includes('.')){c=F[p+'.html']||F[p+'/index.html'];if(c)p=p.includes('.')?p:p+'.html';}if(c===undefined)return null;return new Response(c,{headers:{'content-type':mt(p),'x-bsf-worker':'1','access-control-allow-origin':'*'}});}`;

  // Auth middleware is always present
  const authMiddleware = WORKER_AUTH_MIDDLEWARE;

  let mainHandler: string;
  if (userWorkerCode) {
    // Embed user worker code and route /api/auth/* to auth middleware,
    // resolve AUTH_USER on /api/*, then pass to user code
    mainHandler = `
const userModule=(()=>{${userWorkerCode.replace(/export\s+default\s*/, 'return ')}})();
export default{async fetch(r,e){const u=new URL(r.url);if(r.method==='OPTIONS')return new Response(null,{headers:{'access-control-allow-origin':'*','access-control-allow-methods':'*','access-control-allow-headers':'*'}});if(u.pathname.startsWith('/api/auth/')){const authRes=await handleAuthRoute(r,e);if(authRes)return authRes;}if(u.pathname.startsWith('/api/')){e.AUTH_USER=await resolveAuthUser(r,e);try{const res=await userModule.fetch(r,e);const h=new Headers(res.headers);h.set('access-control-allow-origin','*');return new Response(res.body,{status:res.status,headers:h});}catch(err){return new Response(JSON.stringify({error:String(err)}),{status:500,headers:{'content-type':'application/json','access-control-allow-origin':'*'}});}}const s=serveStatic(r);if(s)return s;return new Response('Not Found',{status:404,headers:{'content-type':'text/plain'}});}};`;
  } else {
    // No user backend — auth routes still work for frontend-only apps that use auth
    mainHandler = `
export default{async fetch(r,e){const u=new URL(r.url);if(r.method==='OPTIONS')return new Response(null,{headers:{'access-control-allow-origin':'*','access-control-allow-methods':'*','access-control-allow-headers':'*'}});if(u.pathname.startsWith('/api/auth/')){const authRes=await handleAuthRoute(r,e);if(authRes)return authRes;}const s=serveStatic(r);if(s)return s;return new Response('Not Found',{status:404,headers:{'content-type':'text/plain'}});}};`;
  }

  return `${filesMap}\n${mimeMap}\n${mimeHelper}\n${staticHandler}\n${authMiddleware}\n${mainHandler}`;
}

async function createD1Database(name: string): Promise<string> {
  const res = await fetch(accountUrl("/d1/database"), {
    method: "POST",
    headers: cfHeaders(),
    body: JSON.stringify({ name: `bsf-${name}` }),
  });
  const data = await res.json();
  if (!data.success) {
    throw new Error(`D1 create failed: ${JSON.stringify(data.errors)}`);
  }
  return data.result.uuid;
}

async function runD1Query(d1Id: string, sql: string): Promise<void> {
  const res = await fetch(accountUrl(`/d1/database/${d1Id}/query`), {
    method: "POST",
    headers: cfHeaders(),
    body: JSON.stringify({ sql }),
  });
  const data = await res.json();
  if (!data.success) {
    console.error("[cf-deploy] D1 query failed:", data.errors);
    // Non-fatal: schema might already exist
  }
}

async function deployWorkerScript(
  scriptName: string,
  workerCode: string,
  d1Id: string,
): Promise<void> {
  const metadata = {
    main_module: "worker.js",
    bindings: [
      { type: "d1", name: "DB", id: d1Id },
    ],
    compatibility_date: "2024-12-01",
    compatibility_flags: ["nodejs_compat"],
  };

  const formData = new FormData();
  formData.append(
    "metadata",
    new Blob([JSON.stringify(metadata)], { type: "application/json" }),
  );
  formData.append(
    "worker.js",
    new Blob([workerCode], { type: "application/javascript+module" }),
    "worker.js",
  );

  const res = await fetch(
    accountUrl(`/workers/scripts/${scriptName}`),
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${process.env.CF_API_TOKEN}`,
      },
      body: formData,
    },
  );
  const data = await res.json();
  if (!data.success) {
    throw new Error(`Worker deploy failed: ${JSON.stringify(data.errors)}`);
  }
}

async function enableWorkersDevSubdomain(scriptName: string): Promise<void> {
  const res = await fetch(
    accountUrl(`/workers/scripts/${scriptName}/subdomain`),
    {
      method: "POST",
      headers: cfHeaders(),
      body: JSON.stringify({ enabled: true }),
    },
  );
  const data = await res.json();
  if (!data.success) {
    // May already be enabled
    console.error("[cf-deploy] Enable subdomain warning:", data.errors);
  }
}

async function getWorkersSubdomain(): Promise<string> {
  const res = await fetch(accountUrl("/workers/subdomain"), {
    headers: cfHeaders(),
  });
  const data = await res.json();
  if (!data.success) {
    throw new Error(`Get subdomain failed: ${JSON.stringify(data.errors)}`);
  }
  return data.result.subdomain;
}

/**
 * Deploy an app to a staging Worker + D1.
 * Uses "-dev" suffix for both script name and D1 database.
 * Skips the deploy lock — staging deploys are fire-and-forget.
 */
export async function deployStagingApp(
  appId: string,
  appFiles: AppFiles,
  existingDevD1Id: string | null,
  existingDevScriptName: string | null,
): Promise<DeployResult> {
  const scriptName = existingDevScriptName || `bsf-app-${appId.slice(0, 8)}-dev`;

  let d1Id = existingDevD1Id;
  if (!d1Id) {
    d1Id = await createD1Database(`${scriptName}`);
  }

  const schemaSql = appFiles["schema.sql"];
  if (schemaSql) {
    await runD1Query(d1Id, schemaSql);
  }

  const workerCode = buildInlineWorker(appFiles, d1Id);
  await deployWorkerScript(scriptName, workerCode, d1Id);
  await enableWorkersDevSubdomain(scriptName);

  const subdomain = await getWorkersSubdomain();
  const url = `https://${scriptName}.${subdomain}.workers.dev`;

  // Save staging info to DB
  await db
    .update(apps)
    .set({
      cfDevScriptName: scriptName,
      cfDevD1Id: d1Id,
      devUrl: url,
      updatedAt: Math.floor(Date.now() / 1000),
    })
    .where(eq(apps.id, appId));

  return { url, d1Id, scriptName };
}

/**
 * Atomic deploy lock: set status='deploying' only if not already deploying.
 * Returns true if lock acquired, false if already deploying.
 */
export async function acquireDeployLock(appId: string): Promise<boolean> {
  const result = await db
    .update(apps)
    .set({ status: "deploying", updatedAt: Math.floor(Date.now() / 1000) })
    .where(and(eq(apps.id, appId), ne(apps.status, "deploying")));
  return (result.rowsAffected ?? 0) > 0;
}

/**
 * Release deploy lock by setting status to the given value.
 */
export async function releaseDeployLock(
  appId: string,
  status: "deployed" | "draft",
  updates?: { deployedUrl?: string; cfScriptName?: string; cfD1Id?: string },
): Promise<void> {
  await db
    .update(apps)
    .set({
      status,
      updatedAt: Math.floor(Date.now() / 1000),
      ...updates,
    })
    .where(eq(apps.id, appId));
}
