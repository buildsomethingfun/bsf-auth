"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { useState, useRef, useEffect, useCallback } from "react";
import { BSF_AUTH_SDK } from "@/lib/bsf-auth-sdk";

type DeployState =
  | { status: "idle" }
  | { status: "deploying" }
  | { status: "done"; url: string }
  | { status: "error"; message: string };

type PreviewState =
  | { status: "idle" }
  | { status: "deploying" }
  | { status: "ready"; url: string }
  | { status: "error"; message: string };

function renderInlineMarkdown(text: string) {
  const parts: React.ReactNode[] = [];
  // Match **bold**, *italic*, and `code` inline
  const regex = /(\*\*(.+?)\*\*|\*(.+?)\*|`(.+?)`)/g;
  let lastIndex = 0;
  let match;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    if (match[2]) {
      parts.push(<strong key={key++}>{match[2]}</strong>);
    } else if (match[3]) {
      parts.push(<em key={key++}>{match[3]}</em>);
    } else if (match[4]) {
      parts.push(
        <code key={key++} style={{ background: "#2a2a2a", padding: "1px 5px", borderRadius: 4, fontSize: "0.9em" }}>
          {match[4]}
        </code>,
      );
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return parts;
}

function buildPreviewHtml(files: Record<string, string>): string | null {
  let html = files["index.html"];
  if (!html) return null;

  // Inline CSS: replace <link rel="stylesheet" href="X"> with <style> contents
  html = html.replace(
    /<link\s+[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*\/?>/gi,
    (_match, href: string) => {
      const name = href.replace(/^\.?\//, "");
      const css = files[name];
      if (css) return `<style>${css}</style>`;
      return _match;
    },
  );
  // Also handle href before rel
  html = html.replace(
    /<link\s+[^>]*href=["']([^"']+)["'][^>]*rel=["']stylesheet["'][^>]*\/?>/gi,
    (_match, href: string) => {
      const name = href.replace(/^\.?\//, "");
      const css = files[name];
      if (css) return `<style>${css}</style>`;
      return _match;
    },
  );

  // Inline JS: replace <script src="X"> with inline <script>
  html = html.replace(
    /<script\s+[^>]*src=["']([^"']+)["'][^>]*><\/script>/gi,
    (_match, src: string) => {
      const name = src.replace(/^\.?\//, "");
      const js = files[name];
      if (js) return `<script>${js}</script>`;
      return _match;
    },
  );

  // Inject auth SDK before </head>
  const sdkScript = `<script>${BSF_AUTH_SDK}</script>`;
  html = html.replace(/<\/head>/i, `${sdkScript}\n</head>`);

  return html;
}

export default function TestUI() {
  const [appId, setAppId] = useState<string | null>(null);
  const [files, setFiles] = useState<Record<string, string>>({});
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [activeTab, setActiveTab] = useState<"chat" | "preview" | "code">("chat");
  const [deploy, setDeploy] = useState<DeployState>({ status: "idle" });
  const [preview, setPreview] = useState<PreviewState>({ status: "idle" });
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const lastPreviewedFilesHash = useRef<string>("");

  const appIdRef = useRef(appId);
  appIdRef.current = appId;

  const hasBackend = useCallback((f: Record<string, string>) => {
    return "worker.js" in f || "schema.sql" in f;
  }, []);

  const chat = useChat({
    transport: new DefaultChatTransport({
      api: "/api/chat",
      headers: appId ? { "X-App-Id": appId, "X-User-Id": "dev-user" } : { "X-User-Id": "dev-user" },
      fetch: async (url, init) => {
        const res = await fetch(url, init);
        const id = res.headers.get("X-App-Id");
        if (id && !appIdRef.current) setAppId(id);
        return res;
      },
    }),
    onFinish: () => {
      if (appIdRef.current) fetchFiles(appIdRef.current);
    },
  });

  const { messages, status } = chat;
  const isLoading = status === "streaming" || status === "submitted";

  async function fetchFiles(id: string) {
    try {
      const res = await fetch(`/api/apps/${id}`, { headers: { "X-User-Id": "dev-user" } });
      if (res.ok) {
        const data = await res.json();
        if (data.files) {
          setFiles(data.files);
          if (!selectedFile && Object.keys(data.files).length > 0) {
            setSelectedFile(Object.keys(data.files)[0]);
          }
        }
      }
    } catch {
      // ignore
    }
  }

  // Poll files every 3s while AI is streaming
  useEffect(() => {
    if (!isLoading || !appIdRef.current) return;
    const interval = setInterval(() => {
      if (appIdRef.current) fetchFiles(appIdRef.current);
    }, 3000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading]);

  // Auto-scroll chat
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  // Update preview when files change
  useEffect(() => {
    if (Object.keys(files).length === 0) return;

    // Build frontend preview HTML
    const html = buildPreviewHtml(files);
    setPreviewHtml(html);

    // Auto-select first file
    if (!selectedFile && Object.keys(files).length > 0) {
      setSelectedFile(Object.keys(files)[0]);
    }

    // Auto-switch to preview on mobile when files first arrive
    if (activeTab === "chat" && html) {
      setActiveTab("preview");
    }

    // Deploy staging if backend files exist and content changed
    const contentHash = JSON.stringify(files);
    if (hasBackend(files) && appIdRef.current && contentHash !== lastPreviewedFilesHash.current) {
      lastPreviewedFilesHash.current = contentHash;
      deployStaging(appIdRef.current);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files]);

  async function deployStaging(id: string) {
    setPreview({ status: "deploying" });
    try {
      const res = await fetch(`/api/apps/${id}/preview`, {
        method: "POST",
        headers: { "X-User-Id": "dev-user" },
      });
      const data = await res.json();
      if (data.url) {
        setPreview({ status: "ready", url: data.url });
      } else {
        setPreview({ status: "error", message: data.error || "Preview deploy failed" });
      }
    } catch (err) {
      setPreview({ status: "error", message: err instanceof Error ? err.message : "Failed" });
    }
  }

  async function handleSend(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!input.trim() || isLoading) return;
    const text = input;
    setInput("");
    if (activeTab !== "chat") setActiveTab("chat");
    await chat.sendMessage({ text });
  }

  async function handleDeploy() {
    if (!appId || deploy.status === "deploying") return;
    setDeploy({ status: "deploying" });
    try {
      const res = await fetch(`/api/apps/${appId}/deploy`, {
        method: "POST",
        headers: { "X-User-Id": "dev-user" },
      });
      const data = await res.json();
      if (data.url) {
        setDeploy({ status: "done", url: data.url });
      } else {
        setDeploy({ status: "error", message: data.error || "Deploy failed" });
      }
    } catch (err) {
      setDeploy({ status: "error", message: err instanceof Error ? err.message : "Deploy failed" });
    }
  }

  // Determine what to show in the preview iframe
  const previewSrc = hasBackend(files) && preview.status === "ready" ? preview.url : null;
  const showFrontendPreview = previewHtml && !hasBackend(files);

  const fileNames = Object.keys(files);
  const hasFiles = fileNames.length > 0;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100dvh",
        fontFamily: "system-ui, sans-serif",
        background: "#0a0a0a",
        color: "#eee",
      }}
    >
      {/* Top bar */}
      <div
        style={{
          padding: "10px 16px",
          borderBottom: "1px solid #222",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexShrink: 0,
        }}
      >
        <h1 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>BSF</h1>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {appId && (
            <span style={{ fontSize: 11, color: "#666" }}>
              {appId.slice(0, 8)}
            </span>
          )}
          {preview.status === "deploying" && (
            <span style={{ fontSize: 11, color: "#8b8bff" }}>Syncing preview...</span>
          )}
          {appId && hasFiles && (
            <button
              onClick={handleDeploy}
              disabled={deploy.status === "deploying"}
              style={{
                padding: "5px 12px",
                borderRadius: 6,
                border: "none",
                background: deploy.status === "deploying" ? "#333" : "#16a34a",
                color: "#fff",
                cursor: deploy.status === "deploying" ? "not-allowed" : "pointer",
                fontSize: 12,
                fontWeight: 500,
              }}
            >
              {deploy.status === "deploying" ? "Publishing..." : "Publish"}
            </button>
          )}
        </div>
      </div>

      {/* Deploy status bar */}
      {deploy.status !== "idle" && (
        <div
          style={{
            padding: "8px 16px",
            fontSize: 13,
            borderBottom: "1px solid #222",
            background:
              deploy.status === "deploying"
                ? "#1a1a2e"
                : deploy.status === "done"
                  ? "#0d2818"
                  : "#2e1a1a",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexShrink: 0,
          }}
        >
          {deploy.status === "deploying" && (
            <span style={{ color: "#8b8bff" }}>Publishing to production...</span>
          )}
          {deploy.status === "done" && (
            <>
              <span style={{ color: "#6fca6f" }}>Published!</span>
              <a
                href={deploy.url}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: "#60a5fa", textDecoration: "underline", fontSize: 13 }}
              >
                {deploy.url}
              </a>
            </>
          )}
          {deploy.status === "error" && (
            <>
              <span style={{ color: "#f87171" }}>Publish failed: {deploy.message}</span>
              <button
                onClick={() => setDeploy({ status: "idle" })}
                style={{
                  background: "none",
                  border: "none",
                  color: "#888",
                  cursor: "pointer",
                  fontSize: 12,
                }}
              >
                Dismiss
              </button>
            </>
          )}
        </div>
      )}

      {/* Mobile tab switcher */}
      <div
        className="mobile-tabs"
        style={{
          display: "none",
          borderBottom: "1px solid #222",
          flexShrink: 0,
        }}
      >
        {(["chat", "preview", "code"] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            style={{
              flex: 1,
              padding: "10px 0",
              border: "none",
              borderBottom: activeTab === tab ? "2px solid #2563eb" : "2px solid transparent",
              background: "transparent",
              color: activeTab === tab ? "#fff" : "#666",
              fontSize: 13,
              fontWeight: 500,
              cursor: "pointer",
              textTransform: "capitalize",
            }}
          >
            {tab}{tab === "code" && hasFiles ? ` (${fileNames.length})` : ""}
          </button>
        ))}
      </div>

      {/* Main content area */}
      <div
        style={{
          flex: 1,
          display: "flex",
          overflow: "hidden",
          minHeight: 0,
        }}
      >
        {/* Chat Panel (left, fixed width) */}
        <div
          className="panel chat-panel"
          data-active={activeTab === "chat"}
          style={{
            width: 360,
            flexShrink: 0,
            display: "flex",
            flexDirection: "column",
            borderRight: "1px solid #222",
            minWidth: 0,
          }}
        >
          <div
            style={{
              flex: 1,
              overflowY: "auto",
              padding: 12,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            {messages.length === 0 && (
              <div style={{ color: "#555", textAlign: "center", marginTop: 40, fontSize: 14 }}>
                Describe an app you want to build
              </div>
            )}
            {messages.map((m) => (
              <div
                key={m.id}
                style={{
                  alignSelf: m.role === "user" ? "flex-end" : "flex-start",
                  background: m.role === "user" ? "#1a3a5c" : "#151515",
                  padding: "8px 12px",
                  borderRadius: 10,
                  maxWidth: "90%",
                  fontSize: 13,
                  lineHeight: 1.5,
                }}
              >
                {m.parts.map((part, i) => {
                  if (part.type === "text") {
                    return (
                      <span key={i} style={{ whiteSpace: "pre-wrap" }}>
                        {renderInlineMarkdown(part.text)}
                      </span>
                    );
                  }
                  // Tool call parts: tool-createFile, tool-readFile, etc. or dynamic-tool
                  if (part.type.startsWith("tool-") || part.type === "dynamic-tool") {
                    const tp = part as { toolName?: string; state?: string; input?: Record<string, unknown>; output?: unknown };
                    const name = tp.toolName ?? part.type.replace("tool-", "");
                    const state = tp.state ?? "input-available";
                    const input = tp.input;

                    const labels: Record<string, string> = {
                      createFile: "Created file",
                      readFile: "Read file",
                      createSchema: "Created schema",
                      listFiles: "Listed files",
                    };
                    const label = labels[name] ?? name;

                    const fileName = input && typeof input === "object" && "path" in input
                      ? String(input.path)
                      : input && typeof input === "object" && "name" in input
                        ? String(input.name)
                        : null;

                    const isLoading = state === "input-streaming" || state === "input-available";

                    return (
                      <div
                        key={i}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          padding: "4px 0",
                          fontSize: 12,
                          color: "#888",
                        }}
                      >
                        <span style={{ color: isLoading ? "#8b8bff" : "#6fca6f" }}>
                          {isLoading ? "⏳" : "✓"}
                        </span>
                        <span>{label}</span>
                        {fileName && (
                          <span style={{ color: "#aaa", fontFamily: "ui-monospace, monospace" }}>
                            {fileName}
                          </span>
                        )}
                      </div>
                    );
                  }
                  return null;
                })}
              </div>
            ))}
            {isLoading && messages.length > 0 && messages[messages.length - 1]?.role !== "assistant" && (
              <div style={{ color: "#666", fontSize: 13 }}>Thinking...</div>
            )}
            <div ref={messagesEndRef} />
          </div>

          <form
            onSubmit={handleSend}
            style={{
              padding: 10,
              borderTop: "1px solid #222",
              display: "flex",
              gap: 6,
              flexShrink: 0,
            }}
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Build me a todo app..."
              style={{
                flex: 1,
                padding: "9px 12px",
                borderRadius: 8,
                border: "1px solid #333",
                background: "#111",
                color: "#eee",
                fontSize: 13,
                outline: "none",
                minWidth: 0,
              }}
            />
            <button
              type="submit"
              disabled={isLoading || !input.trim()}
              style={{
                padding: "9px 16px",
                borderRadius: 8,
                border: "none",
                background: isLoading ? "#333" : "#2563eb",
                color: "#fff",
                cursor: isLoading ? "not-allowed" : "pointer",
                fontSize: 13,
                flexShrink: 0,
              }}
            >
              Send
            </button>
          </form>
        </div>

        {/* Preview Panel (center, flexible) */}
        <div
          className="panel preview-panel"
          data-active={activeTab === "preview"}
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            borderRight: "1px solid #222",
            minWidth: 0,
          }}
        >
          <div
            style={{
              padding: "6px 16px",
              borderBottom: "1px solid #222",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexShrink: 0,
            }}
          >
            <span style={{ fontSize: 12, color: "#888" }}>Preview</span>
            {previewSrc && (
              <a
                href={previewSrc}
                target="_blank"
                rel="noopener noreferrer"
                style={{ fontSize: 11, color: "#555", textDecoration: "none" }}
              >
                {previewSrc.replace("https://", "")}
              </a>
            )}
          </div>

          <div style={{ flex: 1, position: "relative", background: "#fff" }}>
            {showFrontendPreview && (
              <iframe
                srcDoc={previewHtml!}
                sandbox="allow-scripts"
                style={{
                  width: "100%",
                  height: "100%",
                  border: "none",
                  position: "absolute",
                  inset: 0,
                }}
                title="App preview"
              />
            )}
            {previewSrc && (
              <iframe
                src={previewSrc}
                sandbox="allow-scripts allow-same-origin allow-forms"
                style={{
                  width: "100%",
                  height: "100%",
                  border: "none",
                  position: "absolute",
                  inset: 0,
                }}
                title="App preview"
              />
            )}
            {!showFrontendPreview && !previewSrc && (
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  background: "#0a0a0a",
                }}
              >
                <span style={{ color: "#444", fontSize: 14 }}>
                  {preview.status === "deploying"
                    ? "Setting up preview..."
                    : preview.status === "error"
                      ? `Preview error: ${preview.message}`
                      : "Preview will appear here"}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Code Panel (right, fixed width) */}
        <div
          className="panel code-panel"
          data-active={activeTab === "code"}
          style={{
            width: 360,
            flexShrink: 0,
            display: "flex",
            flexDirection: "column",
            background: "#0d0d0d",
          }}
        >
          <div
            style={{
              display: "flex",
              gap: 0,
              borderBottom: "1px solid #222",
              overflowX: "auto",
              flexShrink: 0,
            }}
          >
            {fileNames.map((name) => (
              <button
                key={name}
                onClick={() => setSelectedFile(name)}
                style={{
                  padding: "8px 12px",
                  border: "none",
                  borderBottom:
                    selectedFile === name ? "2px solid #2563eb" : "2px solid transparent",
                  background: "transparent",
                  color: selectedFile === name ? "#fff" : "#888",
                  cursor: "pointer",
                  fontSize: 12,
                  whiteSpace: "nowrap",
                }}
              >
                {name}
              </button>
            ))}
          </div>

          <div style={{ flex: 1, overflowY: "auto", padding: 12 }}>
            {selectedFile && files[selectedFile] ? (
              <pre
                style={{
                  margin: 0,
                  fontSize: 11,
                  lineHeight: 1.5,
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  fontFamily: "ui-monospace, monospace",
                  color: "#ccc",
                }}
              >
                {files[selectedFile]}
              </pre>
            ) : (
              <div style={{ color: "#555", textAlign: "center", marginTop: 40, fontSize: 14 }}>
                {hasFiles ? "Select a file" : "No files yet"}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Responsive styles */}
      <style>{`
        @media (max-width: 768px) {
          .mobile-tabs {
            display: flex !important;
          }
          .panel {
            display: none !important;
            width: 100% !important;
            flex-shrink: 1 !important;
          }
          .panel[data-active="true"] {
            display: flex !important;
          }
        }
      `}</style>
    </div>
  );
}
