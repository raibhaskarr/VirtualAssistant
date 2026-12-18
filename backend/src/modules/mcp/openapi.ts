import { Router, type Request, type Response } from "express";
import { env } from "../../config/env";

export const openapiRouter = Router();

openapiRouter.get("/openapi.json", (_req: Request, res: Response) => {
  const base = env.PUBLIC_URL ?? "https://localhost:3030";

  const spec = {
    openapi: "3.1.0",
    info: {
      title: "Virtual Assistant API",
      version: "0.1.0",
      description: [
        "AI-powered virtual assistant for engineering teams.",
        "Covers memory search, ticket management, todos/standup, and AI agent task orchestration.",
        "Authenticate every request with the X-Api-Key header.",
      ].join(" "),
    },
    servers: [{ url: `${base}/api` }],
    security: [{ ApiKey: [] }],
    components: {
      securitySchemes: {
        ApiKey: { type: "apiKey", in: "header", name: "X-Api-Key" },
      },
    },
    paths: {

      // ── Memory / Entries ────────────────────────────────────────────────────

      "/search": {
        get: {
          operationId: "searchMemory",
          summary: "Semantic search over captured entries (Teams, email, GitHub, meetings)",
          parameters: [
            { name: "q", in: "query", required: true, description: "Natural-language search query", schema: { type: "string" } },
            { name: "topK", in: "query", schema: { type: "integer", default: 10, maximum: 50 }, description: "Max results" },
            { name: "source", in: "query", schema: { type: "string", enum: ["TEAMS", "EMAIL", "GIT", "MEETING", "MANUAL", "API"] } },
            { name: "tag", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "Ranked search results",
              content: { "application/json": { schema: { type: "object", properties: {
                results: { type: "array", items: { type: "object", properties: {
                  score: { type: "number" },
                  chunk: { type: "string", description: "Matching text snippet (up to 400 chars)" },
                  entry: { type: "object", properties: {
                    id: { type: "string" },
                    title: { type: "string" },
                    source: { type: "string" },
                    tags: { type: "array", items: { type: "string" } },
                    createdAt: { type: "string" },
                  } },
                } } },
              } } } },
            },
          },
        },
      },

      "/entries": {
        get: {
          operationId: "listRecentEntries",
          summary: "List the most recently captured entries",
          parameters: [
            { name: "limit", in: "query", schema: { type: "integer", default: 20, maximum: 100 } },
          ],
          responses: {
            "200": {
              description: "Recent entries",
              content: { "application/json": { schema: { type: "object", properties: {
                entries: { type: "array", items: { type: "object", properties: {
                  id: { type: "string" },
                  title: { type: "string" },
                  source: { type: "string" },
                  tags: { type: "array", items: { type: "string" } },
                  createdAt: { type: "string" },
                } } },
              } } } },
            },
          },
        },
      },

      "/entries/{id}": {
        get: {
          operationId: "getEntry",
          summary: "Fetch the full text and metadata of a specific entry",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": {
              description: "Entry detail",
              content: { "application/json": { schema: { type: "object", properties: {
                entry: { type: "object", properties: {
                  id: { type: "string" },
                  title: { type: "string" },
                  text: { type: "string" },
                  source: { type: "string" },
                  tags: { type: "array", items: { type: "string" } },
                  createdAt: { type: "string" },
                } },
              } } } },
            },
          },
        },
      },

      // ── Tickets ─────────────────────────────────────────────────────────────

      "/tickets": {
        get: {
          operationId: "listTickets",
          summary: "List engineering tickets with optional filtering",
          parameters: [
            { name: "status", in: "query", schema: { type: "string", enum: ["OPEN", "IN_PROGRESS", "IN_REVIEW", "CLOSED"] } },
            { name: "issueType", in: "query", schema: { type: "string", enum: ["BUG", "FEATURE", "ENHANCEMENT", "TASK", "CHORE"] } },
            { name: "assigneeEmail", in: "query", schema: { type: "string" } },
            { name: "label", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 50, maximum: 100 } },
          ],
          responses: {
            "200": {
              description: "Tickets",
              content: { "application/json": { schema: { type: "object", properties: {
                tickets: { type: "array", items: { type: "object", properties: {
                  id: { type: "string" },
                  number: { type: "integer" },
                  title: { type: "string" },
                  status: { type: "string" },
                  priority: { type: "string" },
                  issueType: { type: "string" },
                } } },
              } } } },
            },
          },
        },
        post: {
          operationId: "createTicket",
          summary: "Create a new engineering ticket",
          requestBody: {
            required: true,
            content: { "application/json": { schema: { type: "object", required: ["title"], properties: {
              title: { type: "string", maxLength: 200 },
              body: { type: "string", description: "Full description / acceptance criteria" },
              issueType: { type: "string", enum: ["BUG", "FEATURE", "ENHANCEMENT", "TASK", "CHORE"], default: "TASK" },
              priority: { type: "string", enum: ["LOW", "MEDIUM", "HIGH", "URGENT"], default: "MEDIUM" },
              labels: { type: "array", items: { type: "string" } },
              milestone: { type: "string", description: "Sprint or version e.g. Q1 2026" },
              assigneeEmails: { type: "array", items: { type: "string" } },
              estimatePoints: { type: "number" },
            } } } },
          },
          responses: { "201": { description: "Ticket created", content: { "application/json": { schema: { type: "object", properties: { ticket: { type: "object", properties: { id: { type: "string" }, number: { type: "integer" }, title: { type: "string" } } } } } } } } },
        },
      },

      "/tickets/{id}": {
        get: {
          operationId: "getTicket",
          summary: "Get a specific ticket by ID",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Ticket detail" } },
        },
        patch: {
          operationId: "updateTicket",
          summary: "Update a ticket's fields or add a comment",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            content: { "application/json": { schema: { type: "object", properties: {
              status: { type: "string", enum: ["OPEN", "IN_PROGRESS", "IN_REVIEW", "CLOSED"] },
              priority: { type: "string", enum: ["LOW", "MEDIUM", "HIGH", "URGENT"] },
              assigneeEmails: { type: "array", items: { type: "string" } },
              labels: { type: "array", items: { type: "string" } },
              milestone: { type: "string" },
              linkedPrUrl: { type: "string", format: "uri" },
              linkedBranch: { type: "string" },
              estimatePoints: { type: "number" },
              comment: { type: "string", description: "Add a comment to the ticket" },
            } } } },
          },
          responses: { "200": { description: "Ticket updated" } },
        },
      },

      // ── Todos ───────────────────────────────────────────────────────────────

      "/todos": {
        get: {
          operationId: "listTodos",
          summary: "List to-do items (pending by default)",
          parameters: [
            { name: "done", in: "query", schema: { type: "boolean" }, description: "true = completed, false = pending (default)" },
            { name: "assigneeEmail", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 100, maximum: 200 } },
          ],
          responses: {
            "200": {
              description: "Todos",
              content: { "application/json": { schema: { type: "object", properties: {
                todos: { type: "array", items: { type: "object", properties: {
                  id: { type: "string" },
                  title: { type: "string" },
                  done: { type: "boolean" },
                  assigneeEmail: { type: "string" },
                  dueDate: { type: "string" },
                } } },
              } } } },
            },
          },
        },
        post: {
          operationId: "createTodo",
          summary: "Add a personal to-do item",
          requestBody: {
            required: true,
            content: { "application/json": { schema: { type: "object", required: ["title"], properties: {
              title: { type: "string", maxLength: 200 },
              notes: { type: "string" },
              assigneeEmail: { type: "string" },
              dueDate: { type: "string", description: "ISO date e.g. 2026-12-31" },
            } } } },
          },
          responses: { "201": { description: "Todo created", content: { "application/json": { schema: { type: "object", properties: { todo: { type: "object", properties: { id: { type: "string" }, title: { type: "string" } } } } } } } } },
        },
      },

      "/todos/{id}/done": {
        patch: {
          operationId: "markTodoDone",
          summary: "Mark a to-do item as complete",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Todo marked done" } },
        },
      },

      // ── Agent Tasks ─────────────────────────────────────────────────────────

      "/agent/repos": {
        get: {
          operationId: "listRepos",
          summary: "List local git repos available for agent tasks",
          responses: {
            "200": {
              description: "Repos",
              content: { "application/json": { schema: { type: "object", properties: {
                repos: { type: "array", items: { type: "object", properties: {
                  name: { type: "string" },
                  path: { type: "string" },
                  remoteUrl: { type: "string" },
                } } },
              } } } },
            },
          },
        },
      },

      "/agent/tasks": {
        get: {
          operationId: "listAgentTasks",
          summary: "List AI agent tasks (most recent first)",
          responses: {
            "200": {
              description: "Agent tasks",
              content: { "application/json": { schema: { type: "object", properties: {
                tasks: { type: "array", items: { type: "object", properties: {
                  id: { type: "string" },
                  number: { type: "integer" },
                  title: { type: "string" },
                  status: { type: "string", enum: ["QUEUED", "PENDING", "RUNNING", "PENDING_APPROVAL", "DONE", "FAILED"] },
                  repoPath: { type: "string" },
                  createdAt: { type: "string" },
                } } },
              } } } },
            },
          },
        },
        post: {
          operationId: "createAgentTask",
          summary: "Create and start an AI agent task on a repository",
          requestBody: {
            required: true,
            content: { "application/json": { schema: { type: "object", required: ["title", "description", "agents"], properties: {
              title: { type: "string", description: "Short task title" },
              description: { type: "string", description: "Detailed description of work to do" },
              repoPath: { type: "string", description: "Local path or GitHub URL of the repository" },
              agents: { type: "array", items: { type: "string", enum: ["claude-code", "codex", "gemini-cli"] }, default: ["claude-code"] },
              phase: { type: "string", enum: ["plan", "implement", "review"], default: "plan", description: "plan = read-only analysis, implement = make code changes, review = code review" },
              ticketId: { type: "string", description: "Link to a ticket UUID" },
            } } } },
          },
          responses: { "201": { description: "Task created", content: { "application/json": { schema: { type: "object", properties: { task: { type: "object", properties: { id: { type: "string" }, number: { type: "integer" }, title: { type: "string" }, status: { type: "string" } } } } } } } } },
        },
        delete: {
          operationId: "deleteAllAgentTasks",
          summary: "Delete ALL agent tasks (destructive — cannot be undone)",
          responses: { "200": { description: "Tasks deleted" } },
        },
      },

      "/agent/tasks/{taskId}": {
        get: {
          operationId: "getAgentTask",
          summary: "Get full details and run history for an agent task",
          parameters: [{ name: "taskId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Task detail with runs" } },
        },
      },

      "/agent/tasks/{taskId}/approve": {
        post: {
          operationId: "approveAgentTask",
          summary: "Approve a plan-phase task to trigger implementation",
          parameters: [{ name: "taskId", in: "path", required: true, schema: { type: "string" } }],
          requestBody: { content: { "application/json": { schema: { type: "object", properties: { comment: { type: "string", description: "Optional feedback for the implement run" } } } } } },
          responses: { "200": { description: "Implementation started" } },
        },
      },

      "/agent/tasks/{taskId}/message": {
        post: {
          operationId: "sendAgentMessage",
          summary: "Send a message or instruction to an agent task (interrupts if running)",
          parameters: [{ name: "taskId", in: "path", required: true, schema: { type: "string" } }],
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["message"], properties: { message: { type: "string" } } } } } },
          responses: { "200": { description: "Message sent" } },
        },
      },

      "/agent/tasks/{taskId}/stop": {
        post: {
          operationId: "stopAgentTask",
          summary: "Stop a currently running agent task",
          parameters: [{ name: "taskId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Task stopped" } },
        },
      },

      "/agent/tasks/{taskId}/complete": {
        post: {
          operationId: "markTaskComplete",
          summary: "Mark an agent task as complete (cleans up local worktree)",
          parameters: [{ name: "taskId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Task completed" } },
        },
      },

      "/agent/tasks/{taskId}/pr": {
        post: {
          operationId: "createPrForTask",
          summary: "Create a GitHub Pull Request from the agent's branch",
          parameters: [{ name: "taskId", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { type: "object", required: ["title", "baseBranch"], properties: {
              title: { type: "string" },
              body: { type: "string" },
              baseBranch: { type: "string", description: "Target branch e.g. develop or main" },
              reviewers: { type: "array", items: { type: "string" }, description: "GitHub usernames to request review" },
            } } } },
          },
          responses: { "201": { description: "PR created", content: { "application/json": { schema: { type: "object", properties: { prUrl: { type: "string" }, branchName: { type: "string" } } } } } } },
        },
      },

      "/agent/tasks/{taskId}/commit": {
        post: {
          operationId: "commitAndPushTask",
          summary: "Commit any uncommitted changes in the agent's worktree and push the branch",
          parameters: [{ name: "taskId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Branch pushed", content: { "application/json": { schema: { type: "object", properties: { branchName: { type: "string" } } } } } } },
        },
      },

    },
  };

  res.json(spec);
});
