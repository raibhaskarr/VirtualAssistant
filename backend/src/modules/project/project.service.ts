import { prisma } from "../../config/prisma";

export async function listProjects(userId: string) {
  return prisma.project.findMany({
    where: { userId },
    include: { repos: { orderBy: { createdAt: "asc" } } },
    orderBy: { createdAt: "desc" },
  });
}

export async function createProject(userId: string, name: string, description = "") {
  return prisma.project.create({ data: { userId, name, description }, include: { repos: true } });
}

export async function getProject(id: string, userId: string) {
  return prisma.project.findFirst({
    where: { id, userId },
    include: {
      repos: { orderBy: { createdAt: "asc" } },
      tickets: {
        select: { id: true, number: true, title: true, status: true },
        orderBy: { createdAt: "desc" },
        take: 20,
      },
    },
  });
}

export async function updateProject(id: string, userId: string, data: { name?: string; description?: string }) {
  return prisma.project.update({ where: { id }, data, include: { repos: true } });
}

export async function deleteProject(id: string, userId: string) {
  await prisma.project.deleteMany({ where: { id, userId } });
}

export async function addRepo(
  projectId: string,
  userId: string,
  repo: { name: string; path: string; remoteUrl?: string; platform?: string },
) {
  // verify project belongs to user
  const project = await prisma.project.findFirst({ where: { id: projectId, userId } });
  if (!project) throw Object.assign(new Error("Project not found"), { statusCode: 404 });
  return prisma.projectRepo.create({ data: { projectId, ...repo } });
}

export async function removeRepo(projectId: string, repoId: string, userId: string) {
  const project = await prisma.project.findFirst({ where: { id: projectId, userId } });
  if (!project) throw Object.assign(new Error("Project not found"), { statusCode: 404 });
  await prisma.projectRepo.deleteMany({ where: { id: repoId, projectId } });
}
