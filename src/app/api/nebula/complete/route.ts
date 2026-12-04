// POST /api/nebula/complete — guardar partida y acreditar puntos
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { json, readBody, withErrors } from "@/lib/api";

export const POST = withErrors(async (request: Request) => {
  const user = await requireUser();
  if (!user) return json({ error: "No autenticado" }, 401);

  const body = await readBody<{
    waveReached?: number;
    towersBuilt?: number;
    enemiesKilled?: number;
  }>(request);

  const waveReached = Math.min(Math.max(Number(body.waveReached ?? 0), 0), 50);
  const towersBuilt = Math.min(Math.max(Number(body.towersBuilt ?? 0), 0), 20);
  const enemiesKilled = Math.min(Math.max(Number(body.enemiesKilled ?? 0), 0), 500);

  // Puntos recalculados en servidor: oleada×15 + enemigos×3 + torres×5
  const serverPoints = waveReached * 15 + enemiesKilled * 3 + towersBuilt * 5;

  return db.$transaction(async (tx) => {
    const run = await tx.nebulaRun.create({
      data: {
        userId: user.id,
        waveReached,
        towersBuilt,
        enemiesKilled,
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