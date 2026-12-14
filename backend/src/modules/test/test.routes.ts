import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/requireAuth";
import { sendTeamsMessage } from "../../lib/teams-notify";

export const testRouter = Router();
testRouter.use(requireAuth);

const SendSchema = z.object({
  email: z.string().email(),
  message: z.string().optional(),
});

testRouter.post("/test/teams-notify", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { email, message } = SendSchema.parse(req.body);
    const text = message ?? `✅ VA test notification sent at ${new Date().toISOString()}. Teams notifications are working.`;
    await sendTeamsMessage(email, text);
    res.json({ ok: true, sentTo: email });
  } catch (err) {
    next(err);
  }
});
