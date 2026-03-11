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

// Get note for a stock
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
        createdAt: stockNotes.createdAt,
        updatedAt: stockNotes.updatedAt,
      })
      .from(stockNotes)
      .where(
        and(
          eq(stockNotes.userId, req.userId!),
          eq(stockNotes.stockId, stock.id)
        )
      )
      .limit(1);

    if (!note) {
      res.json({ note: null });
      return;
    }

    res.json({
      note: {
        id: note.id,
        content: note.content,
        created_at: note.createdAt,
        updated_at: note.updatedAt,
      },
    });
  } catch (err) {
    console.error("Get note error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Create or update note for a stock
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

    // Try to update existing note first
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
      const [updated] = await db
        .update(stockNotes)
        .set({ content, updatedAt: new Date() })
        .where(eq(stockNotes.id, existing.id))
        .returning({
          id: stockNotes.id,
          content: stockNotes.content,
          createdAt: stockNotes.createdAt,
          updatedAt: stockNotes.updatedAt,
        });

      res.json({
        note: {
          id: updated.id,
          content: updated.content,
          created_at: updated.createdAt,
          updated_at: updated.updatedAt,
        },
      });
    } else {
      const [created] = await db
        .insert(stockNotes)
        .values({
          userId: req.userId!,
          stockId: stock.id,
          content,
        })
        .returning({
          id: stockNotes.id,
          content: stockNotes.content,
          createdAt: stockNotes.createdAt,
          updatedAt: stockNotes.updatedAt,
        });

      res.status(201).json({
        note: {
          id: created.id,
          content: created.content,
          created_at: created.createdAt,
          updated_at: created.updatedAt,
        },
      });
    }
  } catch (err) {
    console.error("Upsert note error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Delete note for a stock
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
