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
      description: "AI agent task management, tickets, todos, and memory search. Authenticate with X-Api-Key header.",
    },
    servers: [{ url: `${base}/api` }],
    security: [{ ApiKey: [] }],
    components: {
      securitySchemes: {
        ApiKey: { type: "apiKey", in: "header", name: "X-Api-Key" },
      },
    },
    paths: {
      "/agent/tasks": {
        get: {
          operationId: "listAgentTasks",
          summary: "List all agent tasks",
          responses: { "200": { description: "List of tasks", content: { "application/json": { schema: { type: "object", properties: { tasks: { type: "array" } } } } } } },
        },
        post: {
          operationId: "createAgentTask",
          summary: "Create and start an agent task",
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["title", "description", "agents"], properties: { title: { type: "string" }, description: { type: "string" }, repoPath: { type: "string" }, agents: { type: "array", items: { type: "string", enum: ["claude-code", "codex", "gemini-cli"] } }, phase: { type: "string", enum: ["plan", "implement", "review"] }, ticketId: { type: "string" } } } } } },
          responses: { "201": { description: "Task created" } },
        },
        delete: {
          operationId: "deleteAllAgentTasks",
          summary: "Delete all agent tasks (destructive)",
          responses: { "200": { description: "Tasks deleted" } },
        },
      },
      "/agent/tasks/{taskId}": {
        get: {
          operationId: "getAgentTask",
          summary: "Get a task by ID",
          parameters: [{ name: "taskId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Task detail" } },
        },
      },
      "/agent/tasks/{taskId}/approve": {
        post: {
          operationId: "approveAgentTask",
          summary: "Approve a plan task to start implementation",
          parameters: [{ name: "taskId", in: "path", required: true, schema: { type: "string" } }],
          requestBody: { content: { "application/json": { schema: { type: "object", properties: { comment: { type: "string" } } } } } },
          responses: { "200": { description: "Task approved" } },
        },
      },
      "/agent/tasks/{taskId}/message": {
        post: {
          operationId: "sendAgentMessage",
          summary: "Send a message to an agent (interrupts if running)",
          parameters: [{ name: "taskId", in: "path", required: true, schema: { type: "string" } }],
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["message"], properties: { message: { type: "string" } } } } } },
          responses: { "200": { description: "Message sent" } },
        },
      },
      "/agent/tasks/{taskId}/stop": {
        post: {
          operationId: "stopAgentTask",
          summary: "Stop a running agent task",
          parameters: [{ name: "taskId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Task stopped" } },
        },
      },
      "/agent/tasks/{taskId}/complete": {
        post: {
          operationId: "markTaskComplete",
          summary: "Mark a task as complete",
          parameters: [{ name: "taskId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Task completed" } },
        },
      },
      "/agent/tasks/{taskId}/pr": {
        post: {
          operationId: "createPrForTask",
          summary: "Create a GitHub PR from the agent's branch",
          parameters: [{ name: "taskId", in: "path", required: true, schema: { type: "string" } }],
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["title", "baseBranch"], properties: { title: { type: "string" }, body: { type: "string" }, baseBranch: { type: "string" }, reviewers: { type: "array", items: { type: "string" } } } } } } },
          responses: { "201": { description: "PR created" } },
        },
      },
      "/agent/tasks/{taskId}/commit": {
        post: {
          operationId: "commitAndPushTask",
          summary: "Commit uncommitted changes and push branch",
          parameters: [{ name: "taskId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Branch pushed" } },
        },
      },
      "/agent/repos": {
        get: {
          operationId: "listRepos",
          summary: "List local git repos available for agent tasks",
          responses: { "200": { description: "List of repos" } },
        },
      },
      "/tickets": {
        get: {
          operationId: "listTickets",
          summary: "List engineering tickets",
          parameters: [{ name: "status", in: "query", schema: { type: "string" } }, { name: "issueType", in: "query", schema: { type: "string" } }, { name: "limit", in: "query", schema: { type: "integer" } }],
          responses: { "200": { description: "Tickets" } },
        },
        post: {
          operationId: "createTicket",
          summary: "Create a new ticket",
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["title"], properties: { title: { type: "string" }, body: { type: "string" }, issueType: { type: "string" }, priority: { type: "string" } } } } } },
          responses: { "201": { description: "Ticket created" } },
        },
      },
    },
  };

  res.json(spec);
});
