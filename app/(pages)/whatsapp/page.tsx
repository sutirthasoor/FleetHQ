"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";

type Status = { status: "disconnected" | "connecting" | "qr" | "connected"; qr: string | null; phone: string | null };
type Convo = {
  id: string; name: string | null; phone: string | null; status: "open" | "resolved"; unreadCount: number;
  lastMessage: string | null; lastMessageAt: string; assignedTo: string | null;
};
type Msg = { id: string; direction: "in" | "out"; type: string; body: string | null; ts: string; sentByName: string | null };
type Agent = { id: string; name: string };

const api = async (path: string, init?: RequestInit) => {
  const r = await fetch(`/api/whatsapp/${path}`, { ...init, headers: { "content-type": "application/json" }, cache: "no-store" });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || "Request failed");
  return data;
};
const time = (d: string) => new Date(d).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export default function WhatsAppInbox() {
  const [wa, setWa] = useState<Status | null>(null);
  const [convos, setConvos] = useState<Convo[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [filter, setFilter] = useState<"all" | "me" | "unassigned">("all");
  const [q, setQ] = useState("");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState("");
  const [newChat, setNewChat] = useState<{ phone: string; text: string } | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const activeRef = useRef<string | null>(null);
  activeRef.current = activeId;

  const poll = useCallback(async () => {
    try {
      const s: Status = await api("status");
      setWa(s);
      if (s.status === "connected") {
        const params = new URLSearchParams();
        if (filter !== "all") params.set("assigned", filter);
        if (q) params.set("q", q);
        setConvos(await api(`conversations?${params}`));
        if (activeRef.current) setMessages(await api(`conversations/${activeRef.current}/messages`));
      }
    } catch (e: any) { setErr(e.message); }
  }, [filter, q]);

  useEffect(() => { poll(); const t = setInterval(poll, wa?.status === "connected" ? 3000 : 2000); return () => clearInterval(t); }, [poll, wa?.status]);
  useEffect(() => { api("agents").then(setAgents).catch(() => {}); }, []);
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: "smooth" }); }, [messages.length]);

  const open = async (id: string) => {
    setActiveId(id);
    setMessages(await api(`conversations/${id}/messages`));
    api(`conversations/${id}`, { method: "PUT", body: JSON.stringify({ read: true }) }).catch(() => {});
    setConvos((c) => c.map((x) => (x.id === id ? { ...x, unreadCount: 0 } : x)));
  };
  const update = async (body: object) => {
    if (!activeId) return;
    try { const c = await api(`conversations/${activeId}`, { method: "PUT", body: JSON.stringify(body) }); setConvos((l) => l.map((x) => (x.id === activeId ? c : x))); }
    catch (e: any) { setErr(e.message); }
  };
  const send = async () => {
    const text = draft.trim(); if (!text || !activeId || sending) return;
    setSending(true); setErr("");
    try { await api(`conversations/${activeId}/messages`, { method: "POST", body: JSON.stringify({ text }) }); setDraft(""); await poll(); }
    catch (e: any) { setErr(e.message); } finally { setSending(false); }
  };
  const connect = async (fresh: boolean) => { try { setWa(await api("connect", { method: "POST", body: JSON.stringify({ fresh }) })); } catch (e: any) { setErr(e.message); } };
  const disconnect = async () => {
    if (!confirm("Unlink WhatsApp? History stays, but you must re-scan to receive new messages.")) return;
    await api("disconnect", { method: "POST" }); setWa({ status: "disconnected", qr: null, phone: null });
  };
  const startChat = async () => {
    if (!newChat) return;
    try { const c = await api("conversations", { method: "POST", body: JSON.stringify(newChat) }); setNewChat(null); await poll(); if (c?.id) open(c.id); }
    catch (e: any) { setErr(e.message); }
  };

  if (!wa || wa.status !== "connected") {
    return (
      <div className="w-full h-full flex items-center justify-center bg-white p-6">
        <div className="max-w-md w-full border border-indigo-100 rounded-2xl p-8 text-center space-y-4 shadow-sm">
          <h1 className="text-xl font-bold text-indigo-900">Connect WhatsApp</h1>
          {err && <p className="text-sm text-red-600">{err}</p>}
          {wa?.status === "qr" && wa.qr ? (
            <>
              <img src={wa.qr} alt="WhatsApp QR" className="mx-auto w-64 h-64 border rounded-xl" />
              <ol className="text-sm text-gray-500 text-left list-decimal pl-6 space-y-1">
                <li>Open WhatsApp on the company phone</li>
                <li>Settings → Linked Devices → Link a Device</li>
                <li>Scan this code (refreshes automatically)</li>
              </ol>
            </>
          ) : wa?.status === "connecting" || !wa ? (
            <p className="text-sm text-gray-500">Starting session…</p>
          ) : (
            <button onClick={() => connect(true)} className="px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold">Generate QR code</button>
          )}
        </div>
      </div>
    );
  }

  const active = convos.find((c) => c.id === activeId);
  const agentName = (id: string | null) => agents.find((a) => a.id === id)?.name;

  return (
    <div className="w-full h-full flex items-center justify-center bg-white">
      <div className="w-[96%] h-[92%] flex border border-gray-200 rounded-2xl overflow-hidden">
        <aside className={`w-full md:w-80 border-r border-gray-200 flex flex-col ${activeId ? "hidden md:flex" : "flex"}`}>
          <div className="p-4 space-y-3 border-b border-gray-100">
            <div className="flex items-center justify-between">
              <div><h1 className="font-bold text-indigo-900">Shared Inbox</h1><p className="text-xs text-indigo-600 font-medium">● +{wa.phone}</p></div>
              <div className="flex gap-1">
                <button title="New chat" onClick={() => setNewChat({ phone: "", text: "" })} className="px-2.5 py-1 rounded-lg hover:bg-indigo-50 text-indigo-700 text-lg">+</button>
                <button title="Unlink" onClick={disconnect} className="px-2.5 py-1 rounded-lg hover:bg-red-50 text-red-500 text-xs font-semibold">Unlink</button>
              </div>
            </div>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or number" className="w-full px-3 py-2 text-sm rounded-lg bg-gray-50 border border-gray-200 outline-none focus:ring-2 ring-indigo-500" />
            <div className="flex gap-1 text-xs font-semibold">
              {(["all", "me", "unassigned"] as const).map((f) => (
                <button key={f} onClick={() => setFilter(f)} className={`px-3 py-1.5 rounded-lg ${filter === f ? "bg-indigo-600 text-white" : "bg-gray-100 text-gray-600"}`}>
                  {f === "me" ? "Mine" : f[0].toUpperCase() + f.slice(1)}
                </button>
              ))}
            </div>
          </div>
          <div className="flex-1 overflow-y-auto">
            {convos.length === 0 && <p className="p-6 text-sm text-gray-400 text-center">No conversations yet</p>}
            {convos.map((c) => (
              <button key={c.id} onClick={() => open(c.id)} className={`w-full text-left px-4 py-3 border-b border-gray-50 hover:bg-gray-50 ${activeId === c.id ? "bg-indigo-50" : ""}`}>
                <div className="flex justify-between gap-2"><span className="font-semibold text-sm truncate">{c.name}</span><span className="text-[11px] text-gray-400">{time(c.lastMessageAt)}</span></div>
                <div className="flex justify-between gap-2 mt-0.5">
                  <span className="text-xs text-gray-500 truncate">{c.lastMessage}</span>
                  {c.unreadCount > 0 && <span className="text-[10px] font-bold bg-indigo-600 text-white rounded-full px-1.5 py-0.5">{c.unreadCount}</span>}
                </div>
                <div className="text-[10px] text-gray-400 mt-1">{agentName(c.assignedTo) ? `👤 ${agentName(c.assignedTo)}` : "Unassigned"}{c.status === "resolved" && " · ✓ Resolved"}</div>
              </button>
            ))}
          </div>
        </aside>

        <section className={`flex-1 flex flex-col min-w-0 ${activeId ? "flex" : "hidden md:flex"}`}>
          {!active ? (
            <div className="flex-1 flex items-center justify-center text-gray-400 text-sm">Select a conversation</div>
          ) : (
            <>
              <header className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-center gap-3">
                <button className="md:hidden text-sm text-indigo-600 font-semibold" onClick={() => setActiveId(null)}>← Back</button>
                <div className="mr-auto min-w-0"><div className="font-bold truncate">{active.name}</div><div className="text-xs text-gray-400">+{active.phone}</div></div>
                <select value={active.assignedTo || ""} onChange={(e) => update({ assignedTo: e.target.value || null })} className="text-xs rounded-lg border border-gray-200 px-2 py-1.5">
                  <option value="">Unassigned</option>
                  {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
                <button onClick={() => update({ status: active.status === "open" ? "resolved" : "open" })} className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200">
                  {active.status === "open" ? "✓ Resolve" : "Reopen"}
                </button>
              </header>
              <div className="flex-1 overflow-y-auto p-4 space-y-2 bg-gray-50">
                {messages.map((m) => (
                  <div key={m.id} className={`flex ${m.direction === "out" ? "justify-end" : "justify-start"}`}>
                    <div className={`max-w-[75%] px-3 py-2 rounded-2xl text-sm shadow-sm ${m.direction === "out" ? "bg-indigo-100" : "bg-white"}`}>
                      {m.direction === "out" && m.sentByName && <div className="text-[10px] font-bold text-indigo-700">{m.sentByName}</div>}
                      {m.type !== "text" && <div className="text-xs italic text-gray-500">[{m.type}] open on phone to view</div>}
                      {m.body && <div className="whitespace-pre-wrap break-words">{m.body}</div>}
                      <div className="text-[10px] text-gray-400 text-right mt-0.5">{time(m.ts)}</div>
                    </div>
                  </div>
                ))}
                <div ref={bottom} />
              </div>
              {err && <p className="px-4 py-1 text-xs text-red-600">{err}</p>}
              <footer className="p-3 border-t border-gray-100 flex gap-2">
                <textarea value={draft} rows={1} onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
                  placeholder="Type a message" className="flex-1 resize-none rounded-xl border border-gray-200 px-3 py-2 text-sm outline-none focus:ring-2 ring-indigo-500" />
                <button onClick={send} disabled={sending || !draft.trim()} className="px-5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold disabled:opacity-50">Send</button>
              </footer>
            </>
          )}
        </section>

        {newChat && (
          <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setNewChat(null)}>
            <div className="bg-white rounded-2xl p-6 w-full max-w-sm space-y-3" onClick={(e) => e.stopPropagation()}>
              <h2 className="font-bold">New WhatsApp chat</h2>
              <input value={newChat.phone} onChange={(e) => setNewChat({ ...newChat, phone: e.target.value })} placeholder="Number with country code, e.g. 919876543210" className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm" />
              <textarea value={newChat.text} onChange={(e) => setNewChat({ ...newChat, text: e.target.value })} placeholder="First message" rows={3} className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm" />
              <button onClick={startChat} className="w-full py-2.5 rounded-xl bg-indigo-600 text-white font-semibold">Send</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
