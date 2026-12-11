// Augment Express Request with the authenticated user, set by requireAuth middleware.
declare namespace Express {
  interface Request {
    user?: {
      id: string;
      email: string;
      role: "ADMIN" | "MEMBER";
    };
  }
}
