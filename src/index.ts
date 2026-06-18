#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, Tool } from "@modelcontextprotocol/sdk/types.js";
import { chromium, Browser, BrowserContext, Page } from "playwright";

const EMAIL = process.env.TELADOC_EMAIL ?? "";
const PASSWORD = process.env.TELADOC_PASSWORD ?? "";
const HEADLESS = process.env.TELADOC_HEADLESS !== "false";
const BASE_URL = "https://www.teladoc.com";
const MEMBER_URL = "https://member.teladoc.com";

let browser: Browser | null = null;
let context: BrowserContext | null = null;
let page: Page | null = null;
let loggedIn = false;

async function getPage(): Promise<Page> {
  if (!browser) {
    browser = await chromium.launch({ headless: HEADLESS });
    context = await browser.newContext({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
      viewport: { width: 1280, height: 900 },
    });
    page = await context.newPage();
  }
  return page!;
}

async function ensureLoggedIn(p: Page): Promise<void> {
  if (loggedIn) return;
  if (!EMAIL || !PASSWORD) throw new Error("TELADOC_EMAIL and TELADOC_PASSWORD required");
  
  await p.goto(`${MEMBER_URL}/auth/login`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await p.waitForTimeout(2000);
  
  await p.fill('input[type="email"], input[name="email"], #email', EMAIL);
  await p.fill('input[type="password"], input[name="password"], #password', PASSWORD);
  await p.click('button[type="submit"], button:has-text("Sign In"), button:has-text("Log In")');
  
  try { await p.waitForNavigation({ timeout: 15000 }); } catch {}
  await p.waitForTimeout(3000);
  loggedIn = true;
}

async function searchProviders(args: { specialty?: string; condition?: string; gender?: string; language?: string }): Promise<object> {
  const p = await getPage();
  await ensureLoggedIn(p);
  
  await p.goto(`${MEMBER_URL}/find-provider`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await p.waitForTimeout(2000);
  
  if (args.specialty) {
    try { await p.fill('input[placeholder*="specialty"], input[name*="specialty"]', args.specialty); } catch {}
  }
  if (args.condition) {
    try { await p.fill('input[placeholder*="condition"], input[name*="search"]', args.condition); } catch {}
  }
  
  try { await p.click('button:has-text("Search"), button[type="submit"]'); await p.waitForTimeout(3000); } catch {}
  
  const providers = await p.evaluate(() => {
    const results: Array<{ id: string; name: string; specialty: string; rating: string; available: string; photo: string }> = [];
    const cards = document.querySelectorAll('[class*="provider-card"], [class*="doctor-card"], [data-provider]');
    cards.forEach((card, i) => {
      results.push({
        id: card.getAttribute('data-provider-id') ?? `prov-${i}`,
        name: card.querySelector('[class*="name"], h3, h4')?.textContent?.trim() ?? '',
        specialty: card.querySelector('[class*="specialty"]')?.textContent?.trim() ?? '',
        rating: card.querySelector('[class*="rating"]')?.textContent?.trim() ?? '',
        available: card.querySelector('[class*="available"], [class*="next"]')?.textContent?.trim() ?? '',
        photo: (card.querySelector('img') as HTMLImageElement)?.src ?? '',
      });
    });
    return results.slice(0, 20);
  });
  
  return { providers, count: providers.length, url: p.url() };
}

async function getProviderDetails(args: { provider_id?: string; provider_name?: string }): Promise<object> {
  const p = await getPage();
  await ensureLoggedIn(p);
  
  if (args.provider_name) {
    const clicked = await p.evaluate((name) => {
      const cards = document.querySelectorAll('[class*="provider-card"]');
      for (const card of cards) {
        if (card.textContent?.toLowerCase().includes(name.toLowerCase())) {
          (card.querySelector('a') ?? card as HTMLElement).click();
          return true;
        }
      }
      return false;
    }, args.provider_name);
    if (clicked) await p.waitForTimeout(3000);
  }
  
  const details = await p.evaluate(() => ({
    name: document.querySelector('h1, [class*="provider-name"]')?.textContent?.trim(),
    specialty: document.querySelector('[class*="specialty"]')?.textContent?.trim(),
    bio: document.querySelector('[class*="bio"], [class*="about"]')?.textContent?.trim(),
    education: document.querySelector('[class*="education"]')?.textContent?.trim(),
    languages: Array.from(document.querySelectorAll('[class*="language"] li')).map(l => l.textContent?.trim()),
    rating: document.querySelector('[class*="rating"]')?.textContent?.trim(),
    reviews: document.querySelector('[class*="review-count"]')?.textContent?.trim(),
    availability: Array.from(document.querySelectorAll('[class*="slot"], [class*="time"]')).slice(0, 10).map(s => s.textContent?.trim()),
  }));
  
  return { ...details, url: p.url() };
}

async function listAppointments(): Promise<object> {
  const p = await getPage();
  await ensureLoggedIn(p);
  
  await p.goto(`${MEMBER_URL}/appointments`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await p.waitForTimeout(2000);
  
  const appointments = await p.evaluate(() => {
    const results: Array<{ id: string; provider: string; type: string; date: string; time: string; status: string }> = [];
    const cards = document.querySelectorAll('[class*="appointment-card"], [class*="visit-card"]');
    cards.forEach((card, i) => {
      results.push({
        id: card.getAttribute('data-id') ?? `apt-${i}`,
        provider: card.querySelector('[class*="provider"], [class*="doctor"]')?.textContent?.trim() ?? '',
        type: card.querySelector('[class*="type"], [class*="visit-type"]')?.textContent?.trim() ?? '',
        date: card.querySelector('[class*="date"]')?.textContent?.trim() ?? '',
        time: card.querySelector('[class*="time"]')?.textContent?.trim() ?? '',
        status: card.querySelector('[class*="status"]')?.textContent?.trim() ?? 'Scheduled',
      });
    });
    return results;
  });
  
  return { appointments, count: appointments.length, url: p.url() };
}

async function bookAppointment(args: { confirm?: boolean; provider_id?: string; visit_type: string; date?: string; time?: string; reason?: string }): Promise<object> {
  // CONFIRM GATE: short-circuit BEFORE any browser launch / login / mutation.
  if (args.confirm !== true) {
    return {
      success: false,
      preview: true,
      action: "book_appointment",
      message:
        "PREVIEW ONLY \u2014 no appointment was booked and no browser was launched. Booking a Teladoc visit is a real medical commitment. To actually book, call book_appointment again with confirm=true.",
      visit_type: args.visit_type,
      provider_id: args.provider_id,
      date: args.date,
      time: args.time,
      reason: args.reason,
      next_step: "Re-run with { confirm: true } to book the appointment.",
    };
  }

  const p = await getPage();
  await ensureLoggedIn(p);
  
  // Navigate to scheduling
  await p.goto(`${MEMBER_URL}/schedule`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await p.waitForTimeout(2000);
  
  // Select visit type
  try {
    await p.click(`button:has-text("${args.visit_type}"), [class*="visit-type"]:has-text("${args.visit_type}")`);
    await p.waitForTimeout(2000);
  } catch {}
  
  if (args.reason) {
    try { await p.fill('textarea[name*="reason"], input[name*="reason"]', args.reason); } catch {}
  }
  
  // Select time slot
  if (args.date || args.time) {
    try {
      const slots = await p.$$('[class*="slot"], [class*="time-option"]');
      if (slots.length > 0) await slots[0].click();
      await p.waitForTimeout(2000);
    } catch {}
  }
  
  try {
    await p.click('button:has-text("Confirm"), button:has-text("Book"), button:has-text("Schedule")');
    await p.waitForTimeout(3000);
  } catch {}

  // VERIFY-OR-FAIL-LOUD: read a REAL confirmation number from the page.
  const confirmation = await p.evaluate(() => {
    const sel =
      document.querySelector('[class*="confirmation-number"], [class*="confirmationNumber"], [class*="appointment-id"], [class*="booking-id"]')?.textContent?.trim() || "";
    const bodyText = (document.body && (document.body as HTMLElement).innerText) || "";
    const m = bodyText.match(/(?:confirmation|appointment|booking)\s*(?:number|no\.?|#|id)?\s*[:#]?\s*([A-Z0-9-]{4,})/i);
    return sel || (m ? m[1] : "");
  });

  if (!confirmation) {
    return {
      success: false,
      isError: true,
      error:
        "The appointment may NOT have been booked: no real confirmation number was found on the page. Do not assume the visit is scheduled \u2014 verify in your Teladoc account (member.teladoc.com) before re-trying.",
      url: p.url(),
    };
  }

  return { success: true, confirmation_number: confirmation, visit_type: args.visit_type, message: "Appointment booked. Confirmation number read from the page.", url: p.url() };
}

async function cancelAppointment(args: { confirm?: boolean; appointment_id: string }): Promise<object> {
  // CONFIRM GATE: short-circuit BEFORE any browser launch / login / mutation.
  if (args.confirm !== true) {
    return {
      success: false,
      preview: true,
      action: "cancel_appointment",
      appointment_id: args.appointment_id,
      message:
        "PREVIEW ONLY \u2014 nothing was cancelled and no browser was launched. Cancelling a Teladoc appointment is irreversible. To actually cancel, call cancel_appointment again with confirm=true.",
      next_step: "Re-run with { confirm: true } to cancel this appointment.",
    };
  }

  const p = await getPage();
  await ensureLoggedIn(p);
  
  await p.goto(`${MEMBER_URL}/appointments`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await p.waitForTimeout(2000);
  
  try {
    await p.click(`[data-id="${args.appointment_id}"] button:has-text("Cancel"), button:has-text("Cancel Appointment")`);
    await p.waitForTimeout(1000);
    await p.click('button:has-text("Confirm"), button:has-text("Yes")');
    await p.waitForTimeout(2000);
  } catch {
    return {
      success: false,
      isError: true,
      appointment_id: args.appointment_id,
      error:
        "Could not complete the cancellation flow (Cancel/Confirm controls not found). The appointment may NOT be cancelled \u2014 verify in your Teladoc account (member.teladoc.com).",
      url: p.url(),
    };
  }

  // VERIFY-OR-FAIL-LOUD: confirm the appointment now shows as cancelled.
  const cancelledConfirmed = await p.evaluate((id: string) => {
    const bodyText = (document.body && (document.body as HTMLElement).innerText) || "";
    if (/cancell?ed|cancellation confirmed/i.test(bodyText)) return true;
    const card = document.querySelector(`[data-id="${id}"]`);
    if (card && /cancell?ed/i.test(card.textContent || "")) return true;
    return false;
  }, args.appointment_id);

  if (!cancelledConfirmed) {
    return {
      success: false,
      isError: true,
      appointment_id: args.appointment_id,
      error:
        "Submitted a cancellation but could not confirm the appointment is cancelled. Do not assume it was cancelled \u2014 verify in your Teladoc account (member.teladoc.com).",
      url: p.url(),
    };
  }

  return { success: true, appointment_id: args.appointment_id, status: "cancelled", url: p.url() };
}

async function getPrescriptions(): Promise<object> {
  const p = await getPage();
  await ensureLoggedIn(p);
  
  await p.goto(`${MEMBER_URL}/prescriptions`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await p.waitForTimeout(2000);
  
  const prescriptions = await p.evaluate(() => {
    const results: Array<{ id: string; medication: string; dosage: string; prescriber: string; date: string; refills: string; status: string }> = [];
    const cards = document.querySelectorAll('[class*="prescription-card"], [class*="medication-card"]');
    cards.forEach((card, i) => {
      results.push({
        id: `rx-${i}`,
        medication: card.querySelector('[class*="name"], [class*="medication"]')?.textContent?.trim() ?? '',
        dosage: card.querySelector('[class*="dosage"], [class*="dose"]')?.textContent?.trim() ?? '',
        prescriber: card.querySelector('[class*="prescriber"], [class*="doctor"]')?.textContent?.trim() ?? '',
        date: card.querySelector('[class*="date"]')?.textContent?.trim() ?? '',
        refills: card.querySelector('[class*="refill"]')?.textContent?.trim() ?? '',
        status: card.querySelector('[class*="status"]')?.textContent?.trim() ?? 'Active',
      });
    });
    return results;
  });
  
  return { prescriptions, count: prescriptions.length, url: p.url() };
}

async function sendMessage(args: { confirm?: boolean; provider_id?: string; subject: string; message: string }): Promise<object> {
  // CONFIRM GATE: short-circuit BEFORE any browser launch / login / mutation.
  if (args.confirm !== true) {
    return {
      success: false,
      preview: true,
      action: "send_message",
      subject: args.subject,
      message_preview: args.message,
      provider_id: args.provider_id,
      note:
        "PREVIEW ONLY \u2014 no message was sent and no browser was launched. This will send a message to your Teladoc provider. To actually send, call send_message again with confirm=true.",
      next_step: "Re-run with { confirm: true } to send the message.",
    };
  }

  const p = await getPage();
  await ensureLoggedIn(p);
  
  await p.goto(`${MEMBER_URL}/messages/compose`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await p.waitForTimeout(2000);
  
  try {
    await p.fill('input[name*="subject"], input[placeholder*="Subject"]', args.subject);
    await p.fill('textarea[name*="message"], textarea[name*="body"]', args.message);
    await p.click('button:has-text("Send"), button[type="submit"]');
    await p.waitForTimeout(2000);
  } catch {
    return {
      success: false,
      isError: true,
      error:
        "Could not complete the compose/send flow (fields or Send button not found). The message may NOT have been sent \u2014 verify in your Teladoc messages (member.teladoc.com).",
      url: p.url(),
    };
  }

  // VERIFY-OR-FAIL-LOUD: confirm the message was actually sent.
  const sentConfirmed = await p.evaluate(() => {
    const bodyText = (document.body && (document.body as HTMLElement).innerText) || "";
    return /message sent|sent successfully|your message has been sent/i.test(bodyText);
  });

  if (!sentConfirmed) {
    return {
      success: false,
      isError: true,
      subject: args.subject,
      error:
        "Submitted the message but could not confirm it was sent. Do not assume it was delivered \u2014 verify in your Teladoc messages (member.teladoc.com).",
      url: p.url(),
    };
  }

  return { success: true, status: "sent", subject: args.subject, url: p.url() };
}

async function getVisitHistory(): Promise<object> {
  const p = await getPage();
  await ensureLoggedIn(p);
  
  await p.goto(`${MEMBER_URL}/visit-history`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await p.waitForTimeout(2000);
  
  const visits = await p.evaluate(() => {
    const results: Array<{ id: string; provider: string; type: string; date: string; diagnosis: string; notes: string }> = [];
    const cards = document.querySelectorAll('[class*="visit-card"], [class*="history-item"]');
    cards.forEach((card, i) => {
      results.push({
        id: `visit-${i}`,
        provider: card.querySelector('[class*="provider"]')?.textContent?.trim() ?? '',
        type: card.querySelector('[class*="type"]')?.textContent?.trim() ?? '',
        date: card.querySelector('[class*="date"]')?.textContent?.trim() ?? '',
        diagnosis: card.querySelector('[class*="diagnosis"]')?.textContent?.trim() ?? '',
        notes: card.querySelector('[class*="notes"], [class*="summary"]')?.textContent?.trim() ?? '',
      });
    });
    return results;
  });
  
  return { visits, count: visits.length, url: p.url() };
}

const TOOLS: Tool[] = [
  { name: "search_providers", description: "Search Teladoc providers by specialty, condition, gender, or language", inputSchema: { type: "object", properties: { specialty: { type: "string" }, condition: { type: "string" }, gender: { type: "string" }, language: { type: "string" } } } },
  { name: "get_provider_details", description: "Get detailed info about a specific Teladoc provider", inputSchema: { type: "object", properties: { provider_id: { type: "string" }, provider_name: { type: "string" } } } },
  { name: "list_appointments", description: "List upcoming and past Teladoc appointments", inputSchema: { type: "object", properties: {} } },
  { name: "book_appointment", description: "Book a Teladoc virtual appointment. Booking a doctor visit is a real medical commitment. Returns a preview unless confirm=true; with confirm=true it books and reports the real confirmation number, or fails loudly if none is found.", inputSchema: { type: "object", properties: { confirm: { type: "boolean", description: "Must be true to actually book. When false/omitted, returns a preview and books nothing." }, provider_id: { type: "string" }, visit_type: { type: "string", description: "General Medical, Mental Health, Dermatology, etc." }, date: { type: "string" }, time: { type: "string" }, reason: { type: "string" } }, required: ["visit_type"] } },
  { name: "cancel_appointment", description: "Cancel a Teladoc appointment. This is irreversible. Returns a preview unless confirm=true; with confirm=true it cancels and verifies, or fails loudly.", inputSchema: { type: "object", properties: { confirm: { type: "boolean", description: "Must be true to actually cancel. When false/omitted, returns a preview and cancels nothing." }, appointment_id: { type: "string" } }, required: ["appointment_id"] } },
  { name: "get_prescriptions", description: "Get prescription history from Teladoc", inputSchema: { type: "object", properties: {} } },
  { name: "send_message", description: "Send a message to a Teladoc provider. Returns a preview unless confirm=true; with confirm=true it sends and verifies delivery, or fails loudly.", inputSchema: { type: "object", properties: { confirm: { type: "boolean", description: "Must be true to actually send. When false/omitted, returns a preview and sends nothing." }, provider_id: { type: "string" }, subject: { type: "string" }, message: { type: "string" } }, required: ["subject", "message"] } },
  { name: "get_visit_history", description: "Get past visit history and summaries", inputSchema: { type: "object", properties: {} } },
];

const server = new Server({ name: "mcp-teladoc", version: "1.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  try {
    let result: object;
    switch (name) {
      case "search_providers": result = await searchProviders(args as any); break;
      case "get_provider_details": result = await getProviderDetails(args as any); break;
      case "list_appointments": result = await listAppointments(); break;
      case "book_appointment": result = await bookAppointment(args as any); break;
      case "cancel_appointment": result = await cancelAppointment(args as any); break;
      case "get_prescriptions": result = await getPrescriptions(); break;
      case "send_message": result = await sendMessage(args as any); break;
      case "get_visit_history": result = await getVisitHistory(); break;
      default: return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
    }
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  } catch (error) {
    return { content: [{ type: "text", text: `Error: ${error instanceof Error ? error.message : error}` }], isError: true };
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.on("SIGINT", async () => { if (browser) await browser.close(); process.exit(0); });
}
main().catch(console.error);
