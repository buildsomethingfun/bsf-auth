import { createHash } from "crypto";
import { db } from "./db";
import { apps } from "./schema";
import { eq, and, ne } from "drizzle-orm";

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

function fileHash(content: string): string {
  const hash = createHash("sha256")
    .update(process.env.CF_ACCOUNT_ID + content)
    .digest("hex");
  return hash.slice(0, 32);
}

type AppFiles = Record<string, string>;

type DeployResult = {
  url: string;
  d1Id: string;
  scriptName: string;
};

/**
 * Deploy an app to Cloudflare Workers + D1.
 * Full flow per README spec.
 */
export async function deployApp(
  appId: string,
  appFiles: AppFiles,
  existingCfD1Id: string | null,
  existingScriptName: string | null,
): Promise<DeployResult> {
  const scriptName = existingScriptName || `bsf-app-${appId.slice(0, 8)}`;

  // Separate worker script from static assets
  const workerCode = appFiles["worker.js"] || generateDefaultWorker();
  const assetFiles: AppFiles = {};
  for (const [path, content] of Object.entries(appFiles)) {
    if (path !== "worker.js" && path !== "schema.sql") {
      assetFiles[path] = content;
    }
  }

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

  // Step 3: Upload assets (if any)
  let assetsJwt: string | null = null;
  if (Object.keys(assetFiles).length > 0) {
    assetsJwt = await uploadAssets(scriptName, assetFiles);
  }

  // Step 4: Deploy Worker script with bindings
  await deployWorkerScript(scriptName, workerCode, d1Id, assetsJwt);

  // Step 5: Enable workers.dev subdomain
  await enableWorkersDevSubdomain(scriptName);

  // Step 6: Get the subdomain
  const subdomain = await getWorkersSubdomain();
  const url = `https://${scriptName}.${subdomain}.workers.dev`;

  return { url, d1Id, scriptName };
}

function generateDefaultWorker(): string {
  return `export default {
  async fetch(request, env) {
    return env.ASSETS.fetch(request);
  },
};`;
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

async function uploadAssets(
  scriptName: string,
  files: AppFiles,
): Promise<string> {
  // Step 1: Build manifest
  const manifest: Record<string, { hash: string; size: number }> = {};
  for (const [path, content] of Object.entries(files)) {
    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    manifest[normalizedPath] = {
      hash: fileHash(content),
      size: Buffer.byteLength(content, "utf-8"),
    };
  }

  // Step 2: Start upload session
  const sessionRes = await fetch(
    accountUrl(`/workers/scripts/${scriptName}/assets-upload-session`),
    {
      method: "POST",
      headers: cfHeaders(),
      body: JSON.stringify({ manifest }),
    },
  );
  const sessionData = await sessionRes.json();
  if (!sessionData.success) {
    throw new Error(`Asset session failed: ${JSON.stringify(sessionData.errors)}`);
  }

  const uploadJwt: string = sessionData.result.jwt;
  const buckets: string[][] = sessionData.result.buckets || [];

  // Step 3: Upload files in buckets
  // Each bucket is an array of hashes that need to be uploaded
  const hashToFile = new Map<string, { path: string; content: string }>();
  for (const [path, content] of Object.entries(files)) {
    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    hashToFile.set(fileHash(content), { path: normalizedPath, content });
  }

  let completionJwt = uploadJwt;

  for (const bucket of buckets) {
    if (bucket.length === 0) continue;

    const formData = new FormData();
    for (const hash of bucket) {
      const file = hashToFile.get(hash);
      if (file) {
        const base64Content = Buffer.from(file.content, "utf-8").toString("base64");
        formData.append(hash, new Blob([base64Content]), hash);
      }
    }

    const uploadRes = await fetch(
      accountUrl("/workers/assets/upload?base64=true"),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${completionJwt}`,
        },
        body: formData,
      },
    );
    const uploadData = await uploadRes.json();
    if (!uploadData.success) {
      throw new Error(`Asset upload failed: ${JSON.stringify(uploadData.errors)}`);
    }
    // Each upload returns a new JWT for the next step
    if (uploadData.result?.jwt) {
      completionJwt = uploadData.result.jwt;
    }
  }

  return completionJwt;
}

async function deployWorkerScript(
  scriptName: string,
  workerCode: string,
  d1Id: string,
  assetsJwt: string | null,
): Promise<void> {
  const metadata: Record<string, unknown> = {
    main_module: "worker.js",
    bindings: [
      { type: "d1", name: "DB", id: d1Id },
    ],
    compatibility_date: "2024-12-01",
    compatibility_flags: ["nodejs_compat"],
  };

  if (assetsJwt) {
    metadata.assets = { jwt: assetsJwt };
    (metadata.bindings as Array<Record<string, string>>).push({
      type: "assets",
      name: "ASSETS",
    });
  }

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
