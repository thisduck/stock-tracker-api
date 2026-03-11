import { Router, Response } from "express";
import { z } from "zod";
import { eq, and, sql } from "drizzle-orm";
import { db } from "../db/pool";
import { stocks, stockNotes } from "../db/schema";
import { authenticate, AuthRequest } from "../middleware/auth";

const router = Router();

const upsertNoteSchema = z.object({
  content: z.string().min(1).max(5000),
});

// Get note for a stock (by symbol)
router.get("/:symbol", authenticate, async (req: AuthRequest, res: Response) => {
  const { symbol } = req.params;

  try {
    const [stock] = await db
      .select({ id: stocks.id })
      .from(stocks)
      .where(eq(sql`UPPER(${stocks.symbol})`, symbol.toUpperCase()))
      .limit(1);

    if (!stock) {
      res.status(404).json({ error: "Stock not found" });
      return;
    }

    const [note] = await db
      .select({
        id: stockNotes.id,
        content: stockNotes.content,
        created_at: stockNotes.createdAt,
        updated_at: stockNotes.updatedAt,
      })
      .from(stockNotes)
      .where(
        and(
          eq(stockNotes.userId, req.userId!),
          eq(stockNotes.stockId, stock.id)
        )
      )
      .limit(1);

    res.json({ note: note || null });
  } catch (err) {
    console.error("Get note error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Create or update note for a stock (by symbol)
router.put("/:symbol", authenticate, async (req: AuthRequest, res: Response) => {
  const { symbol } = req.params;
  const parsed = upsertNoteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() });
    return;
  }

  const { content } = parsed.data;

  try {
    const [stock] = await db
      .select({ id: stocks.id })
      .from(stocks)
      .where(eq(sql`UPPER(${stocks.symbol})`, symbol.toUpperCase()))
      .limit(1);

    if (!stock) {
      res.status(404).json({ error: "Stock not found" });
      return;
    }

    // Check if note already exists
    const [existing] = await db
      .select({ id: stockNotes.id })
      .from(stockNotes)
      .where(
        and(
          eq(stockNotes.userId, req.userId!),
          eq(stockNotes.stockId, stock.id)
        )
      )
      .limit(1);

    if (existing) {
      // Update existing note
      const [updated] = await db
        .update(stockNotes)
        .set({ content, updatedAt: new Date() })
        .where(eq(stockNotes.id, existing.id))
        .returning({
          id: stockNotes.id,
          content: stockNotes.content,
          created_at: stockNotes.createdAt,
          updated_at: stockNotes.updatedAt,
        });

      res.json({ note: updated });
    } else {
      // Create new note
      const [created] = await db
        .insert(stockNotes)
        .values({ userId: req.userId!, stockId: stock.id, content })
        .returning({
          id: stockNotes.id,
          content: stockNotes.content,
          created_at: stockNotes.createdAt,
          updated_at: stockNotes.updatedAt,
        });

      res.status(201).json({ note: created });
    }
  } catch (err) {
    console.error("Upsert note error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Delete note for a stock (by symbol)
router.delete("/:symbol", authenticate, async (req: AuthRequest, res: Response) => {
  const { symbol } = req.params;

  try {
    const [stock] = await db
      .select({ id: stocks.id })
      .from(stocks)
      .where(eq(sql`UPPER(${stocks.symbol})`, symbol.toUpperCase()))
      .limit(1);

    if (!stock) {
      res.status(404).json({ error: "Stock not found" });
      return;
    }

    const deleted = await db
      .delete(stockNotes)
      .where(
        and(
          eq(stockNotes.userId, req.userId!),
          eq(stockNotes.stockId, stock.id)
        )
      )
      .returning({ id: stockNotes.id });

    if (deleted.length === 0) {
      res.status(404).json({ error: "Note not found" });
      return;
    }

    res.json({ message: "Note deleted" });
  } catch (err) {
    console.error("Delete note error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
