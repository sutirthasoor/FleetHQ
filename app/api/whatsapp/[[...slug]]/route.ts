import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, ilike, isNull, or } from "drizzle-orm";
import { db } from "@/app/db";
import { users, waConversations, waMessages } from "@/app/db/schema";
import { getAuthenticatedUser, AuthenticatedUser, AuthenticatedError } from "@/lib/auth/utils";
import { hasPermission } from "@/lib/rbac/utils";

const SVC = process.env.WA_SERVICE_URL;
const SECRET = process.env.WA_SERVICE_SECRET || "";

const svc = async (path: string, body?: unknown) => {
  if (!SVC) throw Object.assign(new Error("WhatsApp service is not configured"), { code: 503 });
  const r = await fetch(`${SVC}${path}`, {
    method: body === undefined && !path.startsWith("/connect") && !path.startsWith("/disconnect") ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-service-secret": SECRET },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || "WhatsApp service error"), { code: r.status });
  return data;
};

async function handle(req: NextRequest, ctx: { params: Promise<{ slug?: string[] }> }) {
  const user = await getAuthenticatedUser(req);
  if (!user || (user as AuthenticatedError).message || (user as AuthenticatedUser).type !== "user") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const u = user as AuthenticatedUser;
  const companyId = u.companyId as string;
  const uid = u.id as string;
  const { slug = [] } = await ctx.params;
  const m = req.method;
  const manage = slug[0] === "connect" || slug[0] === "disconnect";
  if (!(await hasPermission(u, manage ? "whatsapp.manage" : "whatsapp.read"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    // --- connection ---
    if (slug[0] === "status" && m === "GET") return NextResponse.json(await svc(`/status/${companyId}`));
    if (slug[0] === "connect" && m === "POST") {
      const b = await req.json().catch(() => ({}));
      return NextResponse.json(await svc(`/connect/${companyId}`, { fresh: !!b.fresh }));
    }
    if (slug[0] === "disconnect" && m === "POST") return NextResponse.json(await svc(`/disconnect/${companyId}`, {}));

    // --- agents ---
    if (slug[0] === "agents" && m === "GET") {
      const rows = await db.select({ id: users.id, firstName: users.firstName, lastName: users.lastName })
        .from(users).where(and(eq(users.companyId, companyId), eq(users.status, "active"), isNull(users.deletedAt)));
      return NextResponse.json(rows.map((r) => ({ id: r.id, name: `${r.firstName} ${r.lastName}` })));
    }

    if (slug[0] !== "conversations") return NextResponse.json({ error: "Not found" }, { status: 404 });
    const convId = slug[1];
    const scoped = (id: string) => and(eq(waConversations.id, id), eq(waConversations.companyId, companyId));
    const isUuid = (v?: string) => !!v && /^[0-9a-f-]{36}$/i.test(v);

    // --- list / start chat ---
    if (!convId) {
      if (m === "GET") {
        const sp = req.nextUrl.searchParams;
        const conds = [eq(waConversations.companyId, companyId)];
        if (sp.get("assigned") === "me") conds.push(eq(waConversations.assignedTo, uid));
        if (sp.get("assigned") === "unassigned") conds.push(isNull(waConversations.assignedTo));
        const q = sp.get("q")?.slice(0, 50);
        if (q) conds.push(or(ilike(waConversations.name, `%${q}%`), ilike(waConversations.phone, `%${q}%`))!);
        const rows = await db.select().from(waConversations).where(and(...conds))
          .orderBy(desc(waConversations.lastMessageAt)).limit(100);
        return NextResponse.json(rows);
      }
      if (m === "POST") {
        const b = await req.json();
        const phone = String(b.phone || "").replace(/\D/g, "");
        const text = String(b.text || "").trim().slice(0, 4000);
        if (phone.length < 10 || !text) return NextResponse.json({ error: "Phone (with country code) and message are required" }, { status: 400 });
        const { jid } = await svc("/check", { companyId, phone });
        if (!jid) return NextResponse.json({ error: "This number is not on WhatsApp" }, { status: 404 });
        const name = await userName(uid);
        await svc("/send", { companyId, jid, text, userId: uid, userName: name });
        const [c] = await db.select().from(waConversations)
          .where(and(eq(waConversations.companyId, companyId), eq(waConversations.jid, jid))).limit(1);
        return NextResponse.json(c, { status: 201 });
      }
    }

    if (!isUuid(convId)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    const [conv] = await db.select().from(waConversations).where(scoped(convId)).limit(1);
    if (!conv) return NextResponse.json({ error: "Conversation not found" }, { status: 404 });

    // --- single conversation ---
    if (!slug[2]) {
      if (m === "PUT") {
        const b = await req.json();
        const set: Record<string, unknown> = {};
        if ("assignedTo" in b) {
          if (b.assignedTo) {
            const [ok] = await db.select({ id: users.id }).from(users)
              .where(and(eq(users.id, b.assignedTo), eq(users.companyId, companyId))).limit(1);
            if (!ok) return NextResponse.json({ error: "Invalid assignee" }, { status: 400 });
          }
          set.assignedTo = b.assignedTo || null;
        }
        if (["open", "resolved"].includes(b.status)) set.status = b.status;
        if (b.read) set.unreadCount = 0;
        if (Object.keys(set).length) await db.update(waConversations).set(set).where(scoped(convId));
        const [c] = await db.select().from(waConversations).where(scoped(convId)).limit(1);
        return NextResponse.json(c);
      }
    }

    // --- messages ---
    if (slug[2] === "messages") {
      if (m === "GET") {
        const rows = await db.select().from(waMessages)
          .where(eq(waMessages.conversationId, convId)).orderBy(desc(waMessages.ts)).limit(200);
        return NextResponse.json(rows.reverse());
      }
      if (m === "POST") {
        const b = await req.json();
        const text = String(b.text || "").trim().slice(0, 4000);
        if (!text) return NextResponse.json({ error: "Message text is required" }, { status: 400 });
        await svc("/send", { companyId, jid: conv.jid, text, userId: uid, userName: await userName(uid) });
        if (!conv.assignedTo) await db.update(waConversations).set({ assignedTo: uid }).where(scoped(convId));
        return NextResponse.json({ ok: true }, { status: 201 });
      }
    }
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  } catch (e: any) {
    return NextResponse.json({ error: e.message || "WhatsApp request failed" }, { status: e.code || 500 });
  }
}

async function userName(id: string) {
  const [r] = await db.select({ f: users.firstName, l: users.lastName }).from(users).where(eq(users.id, id)).limit(1);
  return r ? `${r.f} ${r.l}` : "Agent";
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
