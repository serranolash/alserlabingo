// POST /api/mineros/complete — guardar partida y acreditar puntos
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { json, readBody, withErrors } from "@/lib/api";

export const POST = withErrors(async (request: Request) => {
  const user = await requireUser();
  if (!user) return json({ error: "No autenticado" }, 401);

  const body = await readBody<{
    level?: number;
    squadSurvived?: number;
    bossDefeated?: boolean;
    pointsEarned?: number;
  }>(request);

  const level = Math.min(Math.max(Number(body.level ?? 1), 1), 10);
  const squadSurvived = Math.min(Math.max(Number(body.squadSurvived ?? 1), 0), 50);
  const bossDefeated = Boolean(body.bossDefeated);
  // Recalcular puntos en servidor para evitar manipulación del cliente:
  // nivel × 10 + mineros vivos × 5 + (boss ? 200 : 0)
  const serverPoints = level * 10 + squadSurvived * 5 + (bossDefeated ? 200 : 0);

  return db.$transaction(async (tx) => {
    const run = await tx.minerRun.create({
      data: {
        userId: user.id,
        level,
        squadSurvived,
        bossDefeated,
        pointsEarned: serverPoints,
      },
    });
    const updated = await tx.user.update({
      where: { id: user.id },
      data: { points: { increment: serverPoints } },
    });
    return json({ run, points: updated.points, awarded: serverPoints });
  });
});