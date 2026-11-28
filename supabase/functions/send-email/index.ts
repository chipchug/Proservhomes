/**
 * send-email — Supabase Edge Function
 * Sends branded HTML email notifications via Resend for all ProServ Homes events.
 *
 * Required secrets (supabase secrets set KEY=value):
 *   RESEND_API_KEY   — from resend.com dashboard (free tier: 3,000/mo)
 *   ADMIN_EMAIL      — Nick's email to receive all admin alerts
 *
 * From:     ProServ Homes <noreply@proservhomes.co>
 * Reply-To: hello@proservhomes.co
 *
 * Events (same interface as send-sms):
 *   job_booked       — homeowner books / admin alert
 *   job_accepted     — homeowner gets assigned notice, contractor gets job notice
 *   job_started      — admin alert with before photos when contractor starts job
 *   job_completed    — contractor payment coming + admin alert
 *   job_complete_homeowner — homeowner receipt/photos link (sent by job-complete-notify)
 *   job_cancelled    — homeowner + contractor cancelled notice
 *   payout_request   — admin only
 *   payout_processed — contractor payment confirmation
 *
 * Payload shape:
 * {
 *   event: string,
 *   job?: { id, service, address?, scheduled_date?, amount? },
 *   homeowner?: { name, email?, phone? },
 *   contractor?: { name, email?, phone? },
 *   amount?: number,   // for payout events
 * }
 */

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const FROM    = "ProServ Homes <noreply@proservhomes.co>";
const REPLY_TO = "hello@proservhomes.co";

interface JobInfo {
  id: string;
  service: string;
  address?: string;
  scheduled_date?: string;
  amount?: number;
  payout_amount?: number; // contractor's pay (never shown as "Estimate" to contractor)
}

interface PersonInfo {
  name: string;
  email?: string;
  phone?: string;
}

interface EmailPayload {
  event: string;
  job?: JobInfo;
  homeowner?: PersonInfo;
  contractor?: PersonInfo;
  amount?: number;
  message?: string;       // free-text for request_acknowledged
  before_photos?: string[]; // public URLs — job_started event
}

function formatCurrency(n?: number): string {
  if (!n) return "";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
}

// ── HTML email template ────────────────────────────────────────────────────
function emailHtml(opts: {
  headline: string;
  body: string;
  jobDetails?: string;
  ctaUrl?: string;
  ctaLabel?: string;
  extraHtml?: string;
}): string {
  const { headline, body, jobDetails = "", ctaUrl, ctaLabel, extraHtml = "" } = opts;
  const ctaHtml = ctaUrl
    ? `<div style="margin-top:24px"><a href="${ctaUrl}" style="display:inline-block;padding:13px 26px;background:#F26310;color:#fff;font-family:Arial,sans-serif;font-size:15px;font-weight:700;text-decoration:none;border-radius:8px">${ctaLabel ?? "View Portal"}</a></div>`
    : "";
  const jobHtml = jobDetails
    ? `<div style="margin-top:20px;padding:16px 18px;background:#f8f8f8;border-radius:10px;border:1px solid #e8e8e8;font-size:14px;line-height:1.6;color:#444">${jobDetails}</div>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${headline}</title>
</head>
<body style="margin:0;padding:0;background:#f0f0f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f0f0f0;padding:32px 16px">
    <tr><td align="center">
      <table width="100%" style="max-width:560px;background:#fff;border-radius:14px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.08)">
        <!-- LOGO HEADER -->
        <tr><td style="background:#ffffff;padding:16px 28px;border-bottom:3px solid #F26310;text-align:center">
          <img src="https://proservhomes.co/assets/logo-white.png"
               alt="ProServ Homes" width="180" style="display:block;height:auto;max-width:180px">
        </td></tr>
        <!-- BODY -->
        <tr><td style="padding:28px 28px 20px">
          <h1 style="margin:0 0 14px;font-family:Arial,sans-serif;font-size:22px;font-weight:800;color:#111;line-height:1.25">${headline}</h1>
          <p style="margin:0;font-size:15px;line-height:1.65;color:#555">${body}</p>
          ${jobHtml}
          ${ctaHtml}
          ${extraHtml}
        </td></tr>
        <!-- FOOTER -->
        <tr><td style="padding:16px 28px 24px;border-top:1px solid #ebebeb">
          <p style="margin:0;font-size:12px;color:#999;line-height:1.5">
            ProServ Homes &nbsp;·&nbsp; <a href="https://proservhomes.co" style="color:#F26310;text-decoration:none">proservhomes.co</a><br>
            Questions? Reply to this email — we read every one.
          </p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

// ── Build outbound email list for each event ───────────────────────────────
interface OutboundEmail {
  to: string;
  subject: string;
  html: string;
  recipient: string;
}

async function buildEmails(payload: EmailPayload, adminEmail?: string): Promise<OutboundEmail[]> {
  const msgs: OutboundEmail[] = [];
  const { event, job, homeowner, contractor } = payload;

  const jobLine = job
    ? `${job.service}${job.address ? ` · ${job.address}` : ""}${job.scheduled_date ? ` · ${job.scheduled_date}` : ""}`
    : "";

  const jobDetailsHtml = job
    ? [
        `<strong>Service:</strong> ${job.service}`,
        job.address   ? `<strong>Address:</strong> ${job.address}` : null,
        job.scheduled_date ? `<strong>Date:</strong> ${job.scheduled_date}` : null,
        job.amount    ? `<strong>Estimate:</strong> ${formatCurrency(job.amount)}` : null,
      ].filter(Boolean).join("<br>")
    : "";

  // ── job_booked ────────────────────────────────────────────────────────────
  if (event === "job_booked") {
    if (homeowner?.email) {
      msgs.push({
        to: homeowner.email,
        recipient: "homeowner",
        subject: "✅ Your ProServ Homes quote request is confirmed",
        html: emailHtml({
          headline: `Got it, ${homeowner.name?.split(" ")[0] ?? "there"}! Your request is in.`,
          body: `Thanks for reaching out! We've received your service request and will contact you shortly to confirm your appointment and answer any questions.`,
          jobDetails: jobDetailsHtml,
          ctaUrl: "https://proservhomes.co/homeowner/",
          ctaLabel: "View My Jobs",
        }),
      });
    }
    if (adminEmail) {
      msgs.push({
        to: adminEmail,
        recipient: "admin",
        subject: `🆕 New booking — ${homeowner?.name ?? "Homeowner"} · ${job?.service ?? "Service"}`,
        html: emailHtml({
          headline: "New booking just came in",
          body: `<strong>${homeowner?.name ?? "A homeowner"}</strong> has submitted a service request.${homeowner?.phone ? `<br>Phone: ${homeowner.phone}` : ""}${homeowner?.email ? `<br>Email: ${homeowner.email}` : ""}`,
          jobDetails: jobDetailsHtml,
          ctaUrl: "https://proservhomes.co/admin/",
          ctaLabel: "Open Admin Portal",
        }),
      });
    }
    return msgs;
  }

  // ── job_started ───────────────────────────────────────────────────────────
  if (event === "job_started") {
    if (adminEmail) {
      const photos = payload.before_photos ?? [];
      // Photos may be base64 data: URIs (blocked by email clients) — upload them to storage
      const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
      const serviceKey  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
      const publicUrls: string[] = [];
      for (const url of photos) {
        if (!url) continue;
        if (url.startsWith("data:")) {
          // Upload to job-photos storage bucket and get a public URL
          try {
            const match = url.match(/^data:(image\/\w+);base64,(.+)$/);
            if (match && supabaseUrl && serviceKey) {
              const mimeType = match[1];
              const ext = mimeType.split("/")[1] ?? "jpg";
              const bytes = Uint8Array.from(atob(match[2]), c => c.charCodeAt(0));
              const path = `before/${job?.id ?? "unknown"}/${crypto.randomUUID()}.${ext}`;
              const uploadResp = await fetch(`${supabaseUrl}/storage/v1/object/job-photos/${path}`, {
                method: "POST",
                headers: { "Authorization": `Bearer ${serviceKey}`, "Content-Type": mimeType, "x-upsert": "true" },
                body: bytes,
              });
              if (uploadResp.ok) {
                publicUrls.push(`${supabaseUrl}/storage/v1/object/public/job-photos/${path}`);
              }
            }
          } catch (_) { /* skip broken photo */ }
        } else {
          publicUrls.push(url);
        }
      }
      const photoHtml = publicUrls.length
        ? `<div style="margin-top:16px"><p style="margin:0 0 8px;font-size:13px;font-weight:700;color:#666;text-transform:uppercase;letter-spacing:.06em">Before Photos</p><div style="display:flex;gap:10px;flex-wrap:wrap">${
            publicUrls.map(u =>
              `<a href="${u}" target="_blank" style="display:block;border-radius:8px;overflow:hidden;border:1px solid #e0e0e0"><img src="${u}" alt="Before photo" style="display:block;width:160px;height:120px;object-fit:cover"></a>`
            ).join("")
          }</div></div>`
        : photos.length
          ? `<p style="margin:8px 0 0;font-size:13px;color:#999">${photos.length} before photo${photos.length>1?"s":""} saved — <a href="https://proservhomes.co/admin/" style="color:#F26310">view in admin portal</a>.</p>`
          : `<p style="margin:8px 0 0;font-size:13px;color:#999">No before photos attached.</p>`;

      msgs.push({
        to: adminEmail,
        recipient: "admin",
        subject: `🔧 Job started — ${contractor?.name ?? "Contractor"} · ${job?.service ?? "Service"}`,
        html: emailHtml({
          headline: "Job started",
          body: `<strong>${contractor?.name ?? "A contractor"}</strong> has started the job for <strong>${homeowner?.name ?? "homeowner"}</strong>.${contractor?.email ? `<br>Contractor: ${contractor.email}` : ""}${photoHtml}`,
          jobDetails: jobDetailsHtml,
          ctaUrl: "https://proservhomes.co/admin/",
          ctaLabel: "Open Admin Portal",
        }),
      });
    }
    return msgs;
  }

  // ── job_accepted ──────────────────────────────────────────────────────────
  // Fires when admin assigns a contractor. Contractor only — no admin, no homeowner.
  if (event === "job_accepted") {
    if (contractor?.email) {
      // Build contractor-specific job details: show payout amount, NOT the customer estimate
      const contractorJobDetailsHtml = job
        ? [
            `<strong>Service:</strong> ${job.service}`,
            job.address        ? `<strong>Address:</strong> ${job.address}` : null,
            job.scheduled_date ? `<strong>Date:</strong> ${job.scheduled_date}` : null,
            (job.payout_amount || job.payout_amount === 0)
              ? `<strong>Your Pay:</strong> ${formatCurrency(job.payout_amount)}`
              : null,
          ].filter(Boolean).join("<br>")
        : "";

      msgs.push({
        to: contractor.email,
        recipient: "contractor",
        subject: `🔔 New Job Alert — ${job?.service ?? "Service"}`,
        html: emailHtml({
          headline: "New Job Alert!",
          body: `You have a new job assigned to you. Log into the contractor portal to view full details.${homeowner?.name ? `<br><br><strong>Customer:</strong> ${homeowner.name}` : ""}`,
          jobDetails: contractorJobDetailsHtml,
          ctaUrl: "https://proservhomes.co/contractor/",
          ctaLabel: "View in Contractor Portal",
        }),
      });
    }
    return msgs;
  }

  // ── job_complete_homeowner ───────────────────────────────────────────────
  // Sent server-side by job-complete-notify (DB trigger), alongside the text.
  // Deep-links straight to the finished job in the homeowner app.
  if (event === "job_complete_homeowner") {
    if (homeowner?.email && job) {
      const first = homeowner.name?.trim().split(/\s+/)[0] || "there";
      msgs.push({
        to: homeowner.email,
        recipient: "homeowner",
        subject: "✅ Your ProServ Homes job is complete — receipt & photos inside",
        html: emailHtml({
          headline: `All done, ${first}!`,
          body: `Your service is complete. Your receipt and before/after photos are ready in your ProServ Homes account — sign in with this email address to see them, pay your invoice, and keep a running history of everything done at your home.`,
          jobDetails: jobDetailsHtml,
          ctaUrl: `https://proservhomes.co/homeowner/?job=${encodeURIComponent(job.id)}`,
          ctaLabel: "View Receipt & Photos",
        }),
      });
    }
    return msgs;
  }

  // ── job_completed ─────────────────────────────────────────────────────────
  // Homeowner email is NOT sent here — job-complete-notify owns it (see above)
  // so it fires from every path and only once.
  if (event === "job_completed") {
    if (contractor?.email) {
      const completedPayDetailsHtml = job
        ? [
            `<strong>Service:</strong> ${job.service}`,
            job.address        ? `<strong>Address:</strong> ${job.address}` : null,
            job.scheduled_date ? `<strong>Date:</strong> ${job.scheduled_date}` : null,
            (job.payout_amount != null && job.payout_amount > 0)
              ? `<strong>Your Pay:</strong> ${formatCurrency(job.payout_amount)}`
              : null,
          ].filter(Boolean).join("<br>")
        : "";
      msgs.push({
        to: contractor.email,
        recipient: "contractor",
        subject: "✓ Job marked complete — payment processing",
        html: emailHtml({
          headline: "Job marked complete!",
          body: `This job has been marked as complete. Payment will be processed within 2–3 business days. Log in to track your earnings or request a payout.`,
          jobDetails: completedPayDetailsHtml,
          ctaUrl: "https://proservhomes.co/contractor/",
          ctaLabel: "View My Earnings",
        }),
      });
    }
    if (adminEmail) {
      msgs.push({
        to: adminEmail,
        recipient: "admin",
        subject: `🎉 Job completed — ${job?.service ?? "Service"} · ${homeowner?.name ?? ""}`,
        html: emailHtml({
          headline: "Job completed",
          body: `<strong>${contractor?.name ?? "A contractor"}</strong> has marked the job complete for <strong>${homeowner?.name ?? "homeowner"}</strong>.`,
          jobDetails: jobDetailsHtml,
          ctaUrl: "https://proservhomes.co/admin/",
          ctaLabel: "Open Admin Portal",
        }),
      });
    }
    return msgs;
  }

  // ── job_cancelled ─────────────────────────────────────────────────────────
  if (event === "job_cancelled") {
    if (homeowner?.email) {
      msgs.push({
        to: homeowner.email,
        recipient: "homeowner",
        subject: "Your ProServ Homes job has been cancelled",
        html: emailHtml({
          headline: "Job cancellation notice",
          body: `Your service request has been cancelled. If this was unexpected or you'd like to rebook, please reply to this email or visit the homeowner portal.`,
          jobDetails: jobDetailsHtml,
          ctaUrl: "https://proservhomes.co/homeowner/",
          ctaLabel: "View My Jobs",
        }),
      });
    }
    if (contractor?.email) {
      msgs.push({
        to: contractor.email,
        recipient: "contractor",
        subject: "Job cancelled — removed from your queue",
        html: emailHtml({
          headline: "Job cancelled",
          body: `This job has been cancelled and removed from your queue. Log in to see your current active jobs.`,
          jobDetails: jobDetailsHtml,
          ctaUrl: "https://proservhomes.co/contractor/",
          ctaLabel: "View My Jobs",
        }),
      });
    }
    if (adminEmail) {
      msgs.push({
        to: adminEmail,
        recipient: "admin",
        subject: `❌ Job cancelled — ${job?.service ?? "Service"} · ${homeowner?.name ?? ""}`,
        html: emailHtml({
          headline: "Job cancelled",
          body: `A job has been cancelled.${homeowner?.name ? `<br><strong>Homeowner:</strong> ${homeowner.name}` : ""}${contractor?.name ? `<br><strong>Contractor:</strong> ${contractor.name}` : ""}`,
          jobDetails: jobDetailsHtml,
          ctaUrl: "https://proservhomes.co/admin/",
          ctaLabel: "Open Admin Portal",
        }),
      });
    }
    return msgs;
  }

  // ── request_acknowledged ─────────────────────────────────────────────────
  if (event === "request_acknowledged") {
    const customMsg = payload.message;
    const firstName = homeowner?.name?.split(" ")[0] ?? "there";
    if (homeowner?.email) {
      msgs.push({
        to: homeowner.email,
        recipient: "homeowner",
        subject: "ProServ Homes — We've received your request",
        html: emailHtml({
          headline: `Thanks, ${firstName} — we're on it!`,
          body: customMsg
            ? customMsg.replace(/\n/g, "<br>")
            : `We've received your service request and will be in touch shortly to confirm your appointment and answer any questions you have.`,
          ctaUrl: "https://proservhomes.co/homeowner/",
          ctaLabel: "View My Requests",
        }),
      });
    }
    if (adminEmail) {
      msgs.push({
        to: adminEmail,
        recipient: "admin",
        subject: `👋 Request acknowledged — ${homeowner?.name ?? "Homeowner"}`,
        html: emailHtml({
          headline: "Request acknowledged",
          body: `You acknowledged the service request from <strong>${homeowner?.name ?? "a homeowner"}</strong>.${homeowner?.email ? `<br>Email: ${homeowner.email}` : ""}${homeowner?.phone ? `<br>Phone: ${homeowner.phone}` : ""}`,
          ctaUrl: "https://proservhomes.co/admin/",
          ctaLabel: "Open Admin Portal",
        }),
      });
    }
    return msgs;
  }

  // ── payment_reminder ─────────────────────────────────────────────────────
  if (event === "payment_reminder") {
    const amount = job?.amount ? formatCurrency(job.amount) : "the balance";
    const svc = job?.service ?? "your recent service";
    if (homeowner?.email) {
      msgs.push({
        to: homeowner.email,
        recipient: "homeowner",
        subject: `⏰ Payment reminder — ${svc} · ProServ Homes`,
        html: emailHtml({
          headline: "Your invoice is ready",
          body: `Hi ${homeowner?.name ?? "there"}, just a friendly reminder that your payment of <strong>${amount}</strong> for <strong>${svc}</strong> is outstanding. You can pay securely online using the link below.`,
          ctaUrl: "https://proservhomes.co/homeowner/",
          ctaLabel: "Pay Now",
        }),
      });
    }
    return msgs;
  }

  // ── payment_link_sent ─────────────────────────────────────────────────────
  if (event === "payment_link_sent") {
    const amount = job?.amount ? formatCurrency(job.amount) : "the balance";
    const svc = job?.service ?? "your service";
    const payUrl = (payload as any).paymentUrl as string | undefined;
    if (homeowner?.email) {
      msgs.push({
        to: homeowner.email,
        recipient: "homeowner",
        subject: `💳 Your payment link is ready — ${svc} · ProServ Homes`,
        html: emailHtml({
          headline: "Ready to complete your booking?",
          body: `Hi ${homeowner?.name ?? "there"}, your payment link for <strong>${svc}</strong> (<strong>${amount}</strong>) is ready. Click the button below to pay securely via card — it only takes a minute.`,
          ctaUrl: payUrl ?? "https://proservhomes.co/homeowner/",
          ctaLabel: "Pay Securely Now",
          extraHtml: payUrl ? `<p style="font-size:13px;color:#888;margin-top:12px">Or copy this link: <a href="${payUrl}" style="color:#f26310">${payUrl}</a></p>` : undefined,
        }),
      });
    }
    return msgs;
  }

  // ── review_request ────────────────────────────────────────────────────────
  if (event === "review_request") {
    const firstName = homeowner?.name?.split(" ")[0] ?? "there";
    const reviewUrl = "https://maps.app.goo.gl/6cJ3hFg3Bf2BSVUP6";
    if (homeowner?.email) {
      msgs.push({
        to: homeowner.email,
        recipient: "homeowner",
        subject: `${firstName}, mind leaving us a quick review? ⭐`,
        html: emailHtml({
          headline: `Thanks for choosing ProServ Homes, ${firstName}!`,
          body: `We hope you're thrilled with the work we did. If you have 30 seconds, leaving us a Google review would mean the world — it helps our small local team get discovered by more homeowners in your area.`,
          ctaUrl: reviewUrl,
          ctaLabel: "⭐ Leave a Google Review",
          extraHtml: `<p style="margin-top:12px;font-size:13px;color:#999">It takes less than 30 seconds — just click the button above and give us a star rating.</p>`,
        }),
      });
    }
    // Admin copy so Nick knows the request was sent
    if (adminEmail) {
      msgs.push({
        to: adminEmail,
        recipient: "admin",
        subject: `⭐ Review request sent — ${homeowner?.name ?? "Homeowner"}`,
        html: emailHtml({
          headline: "Review request sent",
          body: `A Google review request was sent to <strong>${homeowner?.name ?? "the homeowner"}</strong>${homeowner?.email ? ` at ${homeowner.email}` : ""}.${jobLine ? `<br><br>${jobLine}` : ""}`,
          ctaUrl: "https://proservhomes.co/admin/",
          ctaLabel: "Open Admin Portal",
        }),
      });
    }
    return msgs;
  }

  // ── gutter_guard_upsell ───────────────────────────────────────────────────
  if (event === "gutter_guard_upsell") {
    const firstName = homeowner?.name?.split(" ")[0] ?? "there";
    if (homeowner?.email) {
      msgs.push({
        to: homeowner.email,
        recipient: "homeowner",
        subject: `${firstName}, want to never clean gutters again? 🛡️`,
        html: emailHtml({
          headline: "Your gutters look great — keep them that way.",
          body: `Now that your gutters are clean, there's one easy upgrade that means you'll <em>never</em> have to clean them again: <strong>gutter guards</strong>.<br><br>Gutter guards keep leaves, pine needles, and debris out — so water always flows freely and you skip the annual cleaning. We install them starting at <strong>$299</strong> and back them with a 5-year warranty.`,
          ctaUrl: "https://proservhomes.co",
          ctaLabel: "Reply YES — I'm Interested",
          extraHtml: `
            <div style="margin-top:20px;padding:16px 18px;background:#f8fff8;border-radius:10px;border:1px solid #d4edda">
              <p style="margin:0 0 8px;font-weight:700;font-size:14px;color:#1F9B2A">Why gutter guards?</p>
              <ul style="margin:0;padding-left:18px;font-size:14px;color:#555;line-height:2">
                <li>Never clean gutters again</li>
                <li>Prevent water damage &amp; foundation issues</li>
                <li>5-year installation warranty</li>
                <li>Installed same day as cleaning when scheduled together</li>
                <li>Starting at just $299</li>
              </ul>
            </div>
            <p style="margin-top:16px;font-size:13px;color:#888">Just reply to this email or call us and we'll give you an exact price based on your home's linear footage.</p>`,
        }),
      });
    }
    if (adminEmail) {
      msgs.push({
        to: adminEmail,
        recipient: "admin",
        subject: `🛡️ Gutter guard follow-up sent — ${homeowner?.name ?? "Homeowner"}`,
        html: emailHtml({
          headline: "24hr gutter guard follow-up sent",
          body: `A gutter guard upsell email was automatically sent to <strong>${homeowner?.name ?? "the homeowner"}</strong>${homeowner?.email ? ` (${homeowner.email})` : ""} 24 hours after job completion.${jobLine ? `<br><br>${jobLine}` : ""}`,
          ctaUrl: "https://proservhomes.co/admin/",
          ctaLabel: "Open Admin Portal",
        }),
      });
    }
    return msgs;
  }

  // ── fb_lead_alert ─────────────────────────────────────────────────────────
  if (event === "fb_lead_alert") {
    const lead = (payload as any).lead as { group: string; snippet: string; url: string; keywords: string } | undefined;
    if (adminEmail) {
      msgs.push({
        to: adminEmail,
        recipient: "admin",
        subject: `🏠 New Facebook Lead — ${lead?.keywords ?? "Service request"}`,
        html: emailHtml({
          headline: "New Facebook group lead!",
          body: `Someone in a local NJ Facebook group is looking for a service you offer.`,
          jobDetails: [
            lead?.group    ? `<strong>Group:</strong> ${lead.group}` : null,
            lead?.keywords ? `<strong>Keywords matched:</strong> ${lead.keywords}` : null,
            lead?.snippet  ? `<strong>Post:</strong> "${lead.snippet}…"` : null,
          ].filter(Boolean).join("<br>"),
          ctaUrl: lead?.url ?? "https://www.facebook.com",
          ctaLabel: "View Facebook Post →",
          extraHtml: `<p style="margin-top:12px;font-size:13px;color:#888">Respond quickly — these leads book within hours. Reply to the post or send a DM through Facebook.</p>`,
        }),
      });
    }
    return msgs;
  }

  // ── payout_request ────────────────────────────────────────────────────────
  if (event === "payout_request") {
    if (adminEmail) {
      const amount = payload.amount ? formatCurrency(payload.amount) : "an amount";
      msgs.push({
        to: adminEmail,
        recipient: "admin",
        subject: `💰 Payout request — ${contractor?.name ?? "Contractor"} · ${amount}`,
        html: emailHtml({
          headline: "Payout request received",
          body: `<strong>${contractor?.name ?? "A contractor"}</strong> has requested a payout of <strong>${amount}</strong>. Log into the admin portal to review and process.`,
          ctaUrl: "https://proservhomes.co/admin/",
          ctaLabel: "Process Payout",
        }),
      });
    }
    return msgs;
  }

  // ── payout_processed ─────────────────────────────────────────────────────
  if (event === "payout_processed") {
    const amount = payload.amount ? formatCurrency(payload.amount) : "your earnings";
    if (contractor?.email) {
      msgs.push({
        to: contractor.email,
        recipient: "contractor",
        subject: "💵 Payment sent — ProServ Homes",
        html: emailHtml({
          headline: "Payment is on the way!",
          body: `Your payout of <strong>${amount}</strong> has been processed and is on its way to your bank account. It typically arrives within 1–2 business days depending on your bank.`,
          ctaUrl: "https://proservhomes.co/contractor/",
          ctaLabel: "View My Earnings",
        }),
      });
    }
    return msgs;
  }

  // ── contractor_interview_booked ──────────────────────────────────────────
  if (event === "contractor_interview_booked") {
    const applicant = (payload as any).applicant as { name: string; email: string; phone?: string } | undefined;
    const iv = (payload as any).interview as { when: string; iso: string } | undefined;
    const first = applicant?.name?.split(" ")[0] ?? "there";
    if (applicant?.email && iv) {
      msgs.push({
        to: applicant.email,
        recipient: "applicant",
        subject: `📞 Your ProServ Homes call: ${iv.when}`,
        html: emailHtml({
          headline: `You're booked, ${first}.`,
          body: `Nick, owner of ProServ Homes, will call you at <strong>${applicant.phone ?? "the number you gave us"}</strong> on <strong>${iv.when} (Eastern)</strong>. The call takes 15 minutes.<br><br>Have ready: your equipment list, the towns you cover, and your rates for a typical driveway or property. If you need to reschedule, reply to this email.`,
        }),
      });
    }
    if (adminEmail && iv) {
      msgs.push({
        to: adminEmail,
        recipient: "admin",
        subject: `📞 Interview booked: ${applicant?.name ?? "Applicant"} · ${iv.when}`,
        html: emailHtml({
          headline: "New operator interview",
          body: `<strong>${applicant?.name ?? "Applicant"}</strong> booked <strong>${iv.when}</strong>.<br>Phone: <a href="tel:${applicant?.phone ?? ""}" style="color:#F26310">${applicant?.phone ?? "-"}</a><br><br>Open the application in admin for their documents, equipment and the call script.`,
          ctaUrl: "https://proservhomes.co/admin/",
          ctaLabel: "Open Application",
        }),
      });
    }
  }

  // ── contractor_application_submitted ─────────────────────────────────────
  if (event === "contractor_application_submitted") {
    const applicant = (payload as any).applicant as { name: string; email: string } | undefined;
    if (applicant?.email) {
      msgs.push({
        to: applicant.email,
        recipient: "applicant",
        subject: "🙌 Application received — ProServ Homes",
        html: emailHtml({
          headline: `You're in! We'll be in touch, ${applicant.name?.split(" ")[0] ?? "there"}.`,
          body: `Thanks for applying to become a ProServ Pro! Your application has been received and our team will review it shortly.<br><br>We take pride in building a team of true professionals, and we look forward to learning more about you. Once we've had a chance to review your application, we'll follow up with next steps — so keep an eye on your inbox.`,
          ctaUrl: "https://proservhomes.co/contractor/",
          ctaLabel: "Learn About the Portal",
        }),
      });
    }
    if (adminEmail) {
      msgs.push({
        to: adminEmail,
        recipient: "admin",
        subject: `📋 New ProServ Pro Application — ${applicant?.name ?? "Applicant"}`,
        html: emailHtml({
          headline: "New ProServ Pro Application",
          body: `<strong>${applicant?.name ?? "Someone"}</strong> has submitted an application to become a ProServ Pro.${applicant?.email ? `<br>Email: <a href="mailto:${applicant.email}" style="color:#F26310">${applicant.email}</a>` : ""}<br><br>Log into the admin portal to review the full application, including their experience, qualifications, and portfolio photos.`,
          ctaUrl: "https://proservhomes.co/admin/",
          ctaLabel: "Review Application",
        }),
      });
    }
    return msgs;
  }

  // ── contractor_application_denied ─────────────────────────────────────────
  if (event === "contractor_application_denied") {
    const applicant = (payload as any).applicant as { name: string; email: string } | undefined;
    if (applicant?.email) {
      msgs.push({
        to: applicant.email,
        recipient: "applicant",
        subject: "Your ProServ Homes application — an update",
        html: emailHtml({
          headline: `Thanks for your interest, ${applicant.name?.split(" ")[0] ?? "there"}.`,
          body: `Thank you for taking the time to apply to become a ProServ Pro. After careful review, we aren't moving forward with your application at this time — though this is not a reflection of your skills or character.<br><br>We keep all applications on file and often revisit them as our team grows. If a suitable opportunity opens up, we'll be in touch.<br><br>We appreciate your interest in ProServ Homes and wish you the best!`,
        }),
      });
    }
    return msgs;
  }

  // ── contractor_application_approved ──────────────────────────────────────
  if (event === "contractor_application_approved") {
    const applicant = (payload as any).applicant as { name: string; email: string } | undefined;
    const interviewDates = (payload as any).interviewDates as string[] | undefined;
    if (applicant?.email) {
      const dateList = interviewDates?.length
        ? `<ul style="margin:12px 0;padding-left:20px;color:#444;font-size:14px;line-height:2">${interviewDates.map(d => `<li>${d}</li>`).join("")}</ul>`
        : "";
      msgs.push({
        to: applicant.email,
        recipient: "applicant",
        subject: `🎉 Congrats ${applicant.name?.split(" ")[0] ?? ""} — let's set up a call!`,
        html: emailHtml({
          headline: `Great news, ${applicant.name?.split(" ")[0] ?? "there"}!`,
          body: `We reviewed your application and we'd love to set up a quick phone interview to learn more about you and answer any questions you might have about joining the ProServ Pro team.${dateList ? `<br>Here are a few times that work on our end — just reply to this email with your preferred option:${dateList}` : "<br><br>We'll be in touch shortly to find a time that works for both of us."}<br><br>We're excited about the possibility of working together!`,
          ctaUrl: "https://proservhomes.co/contractor/",
          ctaLabel: "View ProServ Pro Portal",
        }),
      });
    }
    return msgs;
  }

  // ── contractor_welcome ────────────────────────────────────────────────────
  if (event === "contractor_welcome") {
    const applicant = (payload as any).applicant as { name: string; email: string } | undefined;
    if (applicant?.email) {
      msgs.push({
        to: applicant.email,
        recipient: "applicant",
        subject: `🏠 Welcome to the team, ${applicant.name?.split(" ")[0] ?? "ProServ Pro"}!`,
        html: emailHtml({
          headline: `Welcome to ProServ Homes, ${applicant.name?.split(" ")[0] ?? ""}!`,
          body: `It was a pleasure speaking with you — you're exactly what ProServ Homes is looking for in a ProServ Pro, and we can't wait to get you started.<br><br><strong>Here's what to expect:</strong><br>
• Use your email and phone number to log into the contractor portal and set up your profile<br>
• Once you're set up, jobs will come directly to you through the app<br>
• <strong>Speed matters!</strong> When a new job arrives, review it immediately and accept it before another ProServ Pro does — jobs go to the first Pro to accept<br>
• Keep your profile up to date with your availability so we can match the right jobs to you<br><br>
We're thrilled to have you on the team. Get ready for some great work ahead!`,
          ctaUrl: "https://proservhomes.co/contractor/",
          ctaLabel: "Set Up Your Profile Now",
        }),
      });
    }
    return msgs;
  }

  return msgs;
}

// ── Send via Resend ───────────────────────────────────────────────────────
async function sendResend(
  apiKey: string,
  email: OutboundEmail
): Promise<{ success: boolean; id?: string; error?: string }> {
  const resp = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: FROM,
      reply_to: REPLY_TO,
      to: [email.to],
      subject: email.subject,
      html: email.html,
    }),
  });

  if (!resp.ok) {
    const err = await resp.text();
    console.error(`[send-email] Resend error for ${email.to}:`, err);
    return { success: false, error: err };
  }

  const data = await resp.json();
  console.log(`[send-email] sent to ${email.to} (${email.recipient}), id: ${data.id}`);
  return { success: true, id: data.id };
}

// ── Main handler ──────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const respond = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  try {
    const apiKey = Deno.env.get("RESEND_API_KEY");
    if (!apiKey) {
      console.warn("[send-email] RESEND_API_KEY not set — email notifications skipped");
      return respond({ sent: 0, message: "RESEND_API_KEY not configured" });
    }

    const adminEmail = Deno.env.get("ADMIN_EMAIL");
    const payload: EmailPayload = await req.json();

    if (!payload.event) {
      return respond({ error: "Missing required field: event" }, 400);
    }

    // Skip OTP — Supabase handles those natively
    if (payload.event === "otp") {
      return respond({ sent: 0, message: "OTP emails handled by Supabase Auth" });
    }

    const emails = await buildEmails(payload, adminEmail);

    if (emails.length === 0) {
      return respond({ sent: 0, message: "No email recipients found in payload" });
    }

    const results = await Promise.all(
      emails.map(async (em) => {
        const result = await sendResend(apiKey, em);
        return { recipient: em.recipient, to: em.to, subject: em.subject, ...result };
      })
    );

    const sent   = results.filter((r) => r.success).length;
    const failed = results.filter((r) => !r.success);

    return respond({ sent, failed: failed.length, results });

  } catch (err) {
    console.error("[send-email] error:", err);
    return respond({ error: err instanceof Error ? err.message : "Unknown error" }, 500);
  }
});
