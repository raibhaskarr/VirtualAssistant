import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/requireAuth";
import {
  createTicket,
  listTickets,
  getTicket,
  updateTicket,
  addComment,
  listSignals,
  updateSignalNotes,
  attachSignalToTicket,
  suggestSignalGrouping,
} from "./tickets.service";
import { createTodo, listTodos, markTodoDone } from "./todos.service";
import { sendTeamsMessage } from "../../lib/teams-notify";

export const ticketsRouter = Router();

ticketsRouter.use(requireAuth);

const IssueTypeSchema = z.enum(["BUG", "FEATURE", "ENHANCEMENT", "TASK", "CHORE"]);
const StatusSchema = z.enum(["OPEN", "IN_PROGRESS", "IN_REVIEW", "QA", "DEPLOYED", "CLOSED"]);
const PrioritySchema = z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]);

const CreateTicketSchema = z.object({
  title: z.string().min(1).max(200),
  body: z.string().optional(),
  issueType: IssueTypeSchema.optional(),
  priority: PrioritySchema.optional(),
  labels: z.array(z.string()).optional(),
  milestone: z.string().optional(),
  assigneeEmails: z.array(z.string().email()).optional(),
  estimatePoints: z.number().int().positive().optional(),
  repoPath: z.string().min(1).optional(),
});

const UpdateTicketSchema = z.object({
  status: StatusSchema.optional(),
  priority: PrioritySchema.optional(),
  assigneeEmails: z.array(z.string().email()).optional(),
  labels: z.array(z.string()).optional(),
  milestone: z.string().nullable().optional(),
  linkedPrUrl: z.string().url().nullable().optional(),
  linkedBranch: z.string().nullable().optional(),
  estimatePoints: z.number().int().positive().nullable().optional(),
  body: z.string().nullable().optional(),
});

const AddCommentSchema = z.object({
  text: z.string().min(1),
});

const ListTicketsSchema = z.object({
  status: StatusSchema.optional(),
  issueType: IssueTypeSchema.optional(),
  assigneeEmail: z.string().optional(),
  label: z.string().optional(),
  limit: z.coerce.number().int().positive().max(500).optional(),
});

// ── Tickets ───────────────────────────────────────────────────────────────────

ticketsRouter.get("/tickets", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const filters = ListTicketsSchema.parse(req.query);
    const tickets = await listTickets({ userId: req.user!.id, ...filters });
    res.json({ tickets });
  } catch (err) {
    next(err);
  }
});

ticketsRouter.post("/tickets", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = CreateTicketSchema.parse(req.body);
    const ticket = await createTicket({ userId: req.user!.id, ...body });
    // Fire-and-forget Teams notification to each assignee
    if (ticket.assigneeEmails.length > 0) {
      const appUrl = process.env["APP_URL"] ?? "https://va.tradesocio.com";
      const msg = `📋 New ticket assigned to you: [#${ticket.number}] ${ticket.title}\n` +
                  `Type: ${ticket.issueType}  Priority: ${ticket.priority}` +
                  (ticket.estimatePoints ? `  Estimate: ${ticket.estimatePoints}pts` : "") +
                  `\n${appUrl}/tickets/${ticket.id}`;
      for (const email of ticket.assigneeEmails) {
        sendTeamsMessage(email, msg).catch((e) => console.warn("[teams-notify]", e.message));
      }
    }
    res.status(201).json({ ticket });
  } catch (err) {
    next(err);
  }
});

ticketsRouter.get("/tickets/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const ticket = await getTicket(req.params.id);
    if (!ticket || ticket.userId !== req.user!.id)
      return res.status(404).json({ error: "Ticket not found." });
    res.json({ ticket });
  } catch (err) {
    next(err);
  }
});

ticketsRouter.patch("/tickets/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = UpdateTicketSchema.parse(req.body);
    const existing = await getTicket(req.params.id);
    if (!existing || existing.userId !== req.user!.id)
      return res.status(404).json({ error: "Ticket not found." });
    const ticket = await updateTicket(req.params.id, body);
    // Notify newly added assignees via Teams
    if (body.assigneeEmails) {
      const prev = new Set(existing.assigneeEmails);
      const newAssignees = body.assigneeEmails.filter((e) => !prev.has(e));
      if (newAssignees.length > 0) {
        const appUrl = process.env["APP_URL"] ?? "https://va.tradesocio.com";
        const msg = `📋 Ticket assigned to you: [#${ticket.number}] ${ticket.title}\n` +
                    `Type: ${ticket.issueType}  Priority: ${ticket.priority}\n` +
                    `${appUrl}/tickets/${ticket.id}`;
        for (const email of newAssignees) {
          sendTeamsMessage(email, msg).catch((e) => console.warn("[teams-notify]", e.message));
        }
      }
    }
    res.json({ ticket });
  } catch (err) {
    next(err);
  }
});

ticketsRouter.post("/tickets/:id/comments", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { text } = AddCommentSchema.parse(req.body);
    const existing = await getTicket(req.params.id);
    if (!existing || existing.userId !== req.user!.id)
      return res.status(404).json({ error: "Ticket not found." });
    const comment = await addComment(req.params.id, req.user!.email, text);
    res.status(201).json({ comment });
  } catch (err) {
    next(err);
  }
});

// ── Signals ───────────────────────────────────────────────────────────────────

ticketsRouter.get("/signals", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const limit = req.query.limit ? Math.min(Number(req.query.limit), 500) : 200;
    const source = typeof req.query.source === "string" && req.query.source !== "all" ? req.query.source : undefined;
    const from = typeof req.query.from === "string" && req.query.from ? new Date(req.query.from) : undefined;
    const to   = typeof req.query.to   === "string" && req.query.to   ? new Date(req.query.to + "T23:59:59Z") : undefined;
    const ticketed = req.query.ticketed === "true" ? true : req.query.ticketed === "false" ? false : undefined;
    const signals = await listSignals({ userId: req.user!.id, ticketed, source, from, to, limit });
    res.json({ signals });
  } catch (err) { next(err); }
});

ticketsRouter.patch("/signals/:id/notes", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { notes } = req.body as { notes: string | null };
    const signal = await updateSignalNotes(req.params.id, req.user!.id, notes ?? null);
    res.json({ signal });
  } catch (err) { next(err); }
});

ticketsRouter.patch("/signals/:id/ticket", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { ticketId } = req.body as { ticketId: string };
    if (!ticketId) return res.status(400).json({ error: "ticketId required" });
    const signal = await attachSignalToTicket(req.params.id, ticketId, req.user!.id);
    res.json({ signal });
  } catch (err) { next(err); }
});

const SuggestGroupingSchema = z.object({
  signalIds: z.array(z.string().uuid()).min(1).max(200),
});

ticketsRouter.post("/signals/suggest-grouping", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { signalIds } = SuggestGroupingSchema.parse(req.body);
    const groups = await suggestSignalGrouping(signalIds, req.user!.id);
    res.json({ groups });
  } catch (err) { next(err); }
});

// ── Todos ─────────────────────────────────────────────────────────────────────

const CreateTodoSchema = z.object({
  title: z.string().min(1).max(200),
  notes: z.string().optional(),
  assigneeEmail: z.string().email().optional(),
  dueDate: z.string().datetime().optional(),
});

ticketsRouter.get("/todos", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const done = req.query.done === "true" ? true : req.query.done === "false" ? false : undefined;
    const todos = await listTodos({ userId: req.user!.id, done });
    res.json({ todos });
  } catch (err) {
    next(err);
  }
});

ticketsRouter.post("/todos", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = CreateTodoSchema.parse(req.body);
    const todo = await createTodo({
      userId: req.user!.id,
      ...body,
      dueDate: body.dueDate ? new Date(body.dueDate) : undefined,
    });
    res.status(201).json({ todo });
  } catch (err) {
    next(err);
  }
});

ticketsRouter.patch("/todos/:id/done", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const todo = await markTodoDone(req.params.id);
    res.json({ todo });
  } catch (err) {
    next(err);
  }
});
