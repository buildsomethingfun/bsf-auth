"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { useState, useRef, useEffect } from "react";

export default function TestUI() {
  const [appId, setAppId] = useState<string | null>(null);
  const [files, setFiles] = useState<Record<string, string>>({});
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const appIdRef = useRef(appId);
  appIdRef.current = appId;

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

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    if (!input.trim() || isLoading) return;
    const text = input;
    setInput("");
    await chat.sendMessage({ text });
  }

  return (
    <div style={{ display: "flex", height: "100vh", fontFamily: "system-ui, sans-serif" }}>
      {/* Chat Panel */}
      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          borderRight: "1px solid #333",
          background: "#0a0a0a",
          color: "#eee",
        }}
      >
        <div
          style={{
            padding: "12px 16px",
            borderBottom: "1px solid #333",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <h1 style={{ margin: 0, fontSize: 18 }}>BSF — Vibe Coding</h1>
          {appId && (
            <span style={{ fontSize: 12, color: "#888" }}>
              App: {appId.slice(0, 8)}...
            </span>
          )}
        </div>

        <div
          style={{
            flex: 1,
            overflowY: "auto",
            padding: 16,
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          {messages.length === 0 && (
            <div style={{ color: "#666", textAlign: "center", marginTop: 40 }}>
              Describe an app you want to build
            </div>
          )}
          {messages.map((m) => (
            <div
              key={m.id}
              style={{
                alignSelf: m.role === "user" ? "flex-end" : "flex-start",
                background: m.role === "user" ? "#1a3a5c" : "#1a1a1a",
                padding: "8px 14px",
                borderRadius: 12,
                maxWidth: "80%",
                whiteSpace: "pre-wrap",
                fontSize: 14,
                lineHeight: 1.5,
              }}
            >
              {m.parts.map((part, i) => {
                if (part.type === "text") return <span key={i}>{part.text}</span>;
                if (part.type.startsWith("tool-")) {
                  const toolPart = part as { type: string; toolName?: string; args?: Record<string, unknown>; state?: string; toolCallId?: string };
                  return (
                    <div
                      key={i}
                      style={{
                        background: "#0d2818",
                        padding: "4px 8px",
                        borderRadius: 6,
                        fontSize: 12,
                        margin: "4px 0",
                        color: "#6fca6f",
                      }}
                    >
                      {toolPart.state === "result" ? "✓" : "⏳"}{" "}
                      {toolPart.toolName}(
                      {Object.entries(toolPart.args || {})
                        .map(([k, v]) => {
                          const s = typeof v === "string" ? v : String(v);
                          return `${k}: ${s.length > 30 ? s.slice(0, 30) + "..." : s}`;
                        })
                        .join(", ")}
                      )
                    </div>
                  );
                }
                return null;
              })}
            </div>
          ))}
          {isLoading && messages.length > 0 && messages[messages.length - 1]?.role !== "assistant" && (
            <div style={{ color: "#888", fontSize: 13 }}>Thinking...</div>
          )}
          <div ref={messagesEndRef} />
        </div>

        <form
          onSubmit={handleSend}
          style={{
            padding: 12,
            borderTop: "1px solid #333",
            display: "flex",
            gap: 8,
          }}
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Build me a todo app..."
            style={{
              flex: 1,
              padding: "10px 14px",
              borderRadius: 8,
              border: "1px solid #444",
              background: "#111",
              color: "#eee",
              fontSize: 14,
              outline: "none",
            }}
          />
          <button
            type="submit"
            disabled={isLoading || !input.trim()}
            style={{
              padding: "10px 20px",
              borderRadius: 8,
              border: "none",
              background: isLoading ? "#333" : "#2563eb",
              color: "#fff",
              cursor: isLoading ? "not-allowed" : "pointer",
              fontSize: 14,
            }}
          >
            Send
          </button>
        </form>
      </div>

      {/* File Preview Panel */}
      <div
        style={{
          width: 420,
          display: "flex",
          flexDirection: "column",
          background: "#0d0d0d",
          color: "#eee",
        }}
      >
        <div
          style={{
            padding: "12px 16px",
            borderBottom: "1px solid #333",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <h2 style={{ margin: 0, fontSize: 16 }}>Files</h2>
          {appId && (
            <button
              onClick={async () => {
                const res = await fetch(`/api/apps/${appId}/deploy`, { method: "POST", headers: { "X-User-Id": "dev-user" } });
                const data = await res.json();
                if (data.url) {
                  window.open(data.url, "_blank");
                } else {
                  alert(data.error || "Deploy failed");
                }
              }}
              style={{
                padding: "6px 14px",
                borderRadius: 6,
                border: "none",
                background: "#16a34a",
                color: "#fff",
                cursor: "pointer",
                fontSize: 13,
              }}
            >
              Deploy
            </button>
          )}
        </div>

        <div
          style={{
            display: "flex",
            gap: 0,
            borderBottom: "1px solid #333",
            overflowX: "auto",
          }}
        >
          {Object.keys(files).map((name) => (
            <button
              key={name}
              onClick={() => setSelectedFile(name)}
              style={{
                padding: "8px 14px",
                border: "none",
                borderBottom:
                  selectedFile === name ? "2px solid #2563eb" : "2px solid transparent",
                background: "transparent",
                color: selectedFile === name ? "#fff" : "#888",
                cursor: "pointer",
                fontSize: 13,
                whiteSpace: "nowrap",
              }}
            >
              {name}
            </button>
          ))}
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: 16 }}>
          {selectedFile && files[selectedFile] ? (
            <pre
              style={{
                margin: 0,
                fontSize: 12,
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
            <div style={{ color: "#666", textAlign: "center", marginTop: 40 }}>
              {Object.keys(files).length === 0
                ? "No files yet"
                : "Select a file to preview"}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
