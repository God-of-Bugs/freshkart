import { definePrivilegedContracts, definePrivilegedHandlers, z } from "@hatch/space-sdk";
import { spawn } from "node:child_process";

// Host-side contracts for work an action worker cannot do itself. The only
// one today is sending the login-code email: it shells out to the Gmail
// connector CLI connected to the store owner's account, directly from the
// server, so a customer's sign-in never has to wait for a background agent
// task (which surfaced as a request on the owner's side before the code
// could go out).
export const privileged = definePrivilegedContracts({
  sendOtpEmail: {
    request: z.object({
      to: z.string().email().max(120),
      code: z.string().regex(/^\d{6}$/),
    }),
    response: z.object({ sent: z.boolean(), detail: z.string() }),
    timeoutMs: 60000,
  },
});

const GMAIL_CLI = "/opt/hatch/bin/hatch_gws_cli";

function runGmailSend(to: string, code: string): Promise<{ sent: boolean; detail: string }> {
  const subject = "Your FreshKart login code";
  const body =
    "Your FreshKart one-time login code is " + code + ". It is valid for 10 minutes. " +
    "If you did not request this code, you can ignore this email.";
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const done = (r: { sent: boolean; detail: string }) => { if (!settled) { settled = true; resolve(r); } };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(GMAIL_CLI, ["gmail", "+send", "--to", to, "--subject", subject, "--body", body], {
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      done({ sent: false, detail: "Gmail send failed to start: " + (err instanceof Error ? err.message : String(err)) });
      return;
    }
    // Stay inside the privileged transport timeout: report failure instead
    // of hanging the customer's sign-in.
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* already gone */ } done({ sent: false, detail: "Gmail send timed out." }); }, 25000);
    child.stdout?.on("data", (d: Buffer) => { stdout += d.toString(); });
    child.stderr?.on("data", (d: Buffer) => { stderr += d.toString(); });
    child.on("error", (err) => { clearTimeout(timer); done({ sent: false, detail: "Gmail send failed to start: " + err.message }); });
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      const combined = stdout + "\n" + stderr;
      if (exitCode === 0 && !/approval_expired|declined|not connected/i.test(combined)) {
        done({ sent: true, detail: "Login code email sent." });
      } else {
        done({ sent: false, detail: ("Gmail send did not complete (exit " + String(exitCode) + "). " + (stderr || stdout).slice(0, 200)).trim() });
      }
    });
  });
}

export const privilegedHandlers = definePrivilegedHandlers(privileged, {
  async sendOtpEmail(args) {
    return runGmailSend(args.to, args.code);
  },
});
