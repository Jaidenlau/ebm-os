import "dotenv/config";
import Anthropic from "@anthropic-ai/sdk";
const c = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0 });
(async () => {
  for (let i = 0; i < 40; i++) {
    try {
      await c.messages.create({ model: "claude-haiku-5-5", max_tokens: 5, messages: [{ role: "user", content: "Reply OK" }] });
      console.log("CREDIT OK at", new Date().toISOString());
      process.exit(0);
    } catch (e) {
      const m = (e as Error).message;
      if (!/credit balance/i.test(m)) console.log("OTHER ERROR", m.slice(0, 200));
      await new Promise((r) => setTimeout(r, 15000));
    }
  }
  console.log("still no credit after 10 min");
  process.exit(1);
})();
