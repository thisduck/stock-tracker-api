import { Router, Request, Response } from "express";
import { z } from "zod";
import { eq, and, or, ilike, asc, desc, sql } from "drizzle-orm";
import { db } from "../db/pool";
import { stocks, stockPriceHistory, stockNotes } from "../db/schema";
import { authenticate, AuthRequest } from "../middleware/auth";

const router = Router();

const searchSchema = z.object({
  q: z.string().min(1),
});

const createNoteSchema = z.object({
  content: z.string().trim().min(1).max(1000),
});

const updateNoteSchema = z.object({
  content: z.string().trim().min(1).max(1000),
});

const noteParamsSchema = z.object({
  noteId: z.coerce.number().int().positive(),
});

async function findStockBySymbol(symbol: string) {
  const [stock] = await db
    .select({ id: stocks.id, symbol: stocks.symbol })
    .from(stocks)
    .where(eq(sql`UPPER(${stocks.symbol})`, symbol.toUpperCase()))
    .limit(1);

  return stock;
}

// Search stocks - requires auth
router.get("/search", authenticate, async (req: Request, res: Response) => {
  const parsed = searchSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Query parameter 'q' is required" });
    return;
  }

  const { q } = parsed.data;
  const term = `%${q}%`;

  try {
    const result = await db
      .select({
        id: stocks.id,
        symbol: stocks.symbol,
        name: stocks.name,
        sector: stocks.sector,
        current_price: stocks.currentPrice,
        daily_change: stocks.dailyChange,
        daily_change_percent: stocks.dailyChangePercent,
        market_cap: stocks.marketCap,
        volume: stocks.volume,
      })
      .from(stocks)
      .where(
        or(
          ilike(stocks.symbol, term),
          ilike(stocks.name, term)
        )
      )
      .orderBy(stocks.symbol)
      .limit(20);

    res.json({ stocks: result });
  } catch (err) {
    console.error("Search error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Get notes for a stock
router.get("/:symbol/notes", authenticate, async (req: AuthRequest, res: Response) => {
  const { symbol } = req.params;

  try {
    const stock = await findStockBySymbol(symbol);
    if (!stock) {
      res.status(404).json({ error: "Stock not found" });
      return;
    }

    const notes = await db
      .select({
        id: stockNotes.id,
        content: stockNotes.content,
        created_at: stockNotes.createdAt,
        updated_at: stockNotes.updatedAt,
      })
      .from(stockNotes)
      .where(
        and(
          eq(stockNotes.stockId, stock.id),
          eq(stockNotes.userId, req.userId!)
        )
      )
      .orderBy(desc(stockNotes.updatedAt), desc(stockNotes.createdAt));

    res.json({ notes });
  } catch (err) {
    console.error("Stock notes fetch error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Create note for a stock
router.post("/:symbol/notes", authenticate, async (req: AuthRequest, res: Response) => {
  const { symbol } = req.params;
  const parsed = createNoteSchema.safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() });
    return;
  }

  try {
    const stock = await findStockBySymbol(symbol);
    if (!stock) {
      res.status(404).json({ error: "Stock not found" });
      return;
    }

    const [inserted] = await db
      .insert(stockNotes)
      .values({
        userId: req.userId!,
        stockId: stock.id,
        content: parsed.data.content,
      })
      .returning({
        id: stockNotes.id,
        content: stockNotes.content,
        created_at: stockNotes.createdAt,
        updated_at: stockNotes.updatedAt,
      });

    res.status(201).json({ note: inserted });
  } catch (err) {
    console.error("Stock note create error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Update note for a stock
router.put("/:symbol/notes/:noteId", authenticate, async (req: AuthRequest, res: Response) => {
  const { symbol } = req.params;
  const params = noteParamsSchema.safeParse(req.params);
  const body = updateNoteSchema.safeParse(req.body);

  if (!params.success || !body.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }

  try {
    const stock = await findStockBySymbol(symbol);
    if (!stock) {
      res.status(404).json({ error: "Stock not found" });
      return;
    }

    const [updated] = await db
      .update(stockNotes)
      .set({
        content: body.data.content,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(stockNotes.id, params.data.noteId),
          eq(stockNotes.stockId, stock.id),
          eq(stockNotes.userId, req.userId!)
        )
      )
      .returning({
        id: stockNotes.id,
        content: stockNotes.content,
        created_at: stockNotes.createdAt,
        updated_at: stockNotes.updatedAt,
      });

    if (!updated) {
      res.status(404).json({ error: "Note not found" });
      return;
    }

    res.json({ note: updated });
  } catch (err) {
    console.error("Stock note update error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Delete note for a stock
router.delete("/:symbol/notes/:noteId", authenticate, async (req: AuthRequest, res: Response) => {
  const { symbol } = req.params;
  const params = noteParamsSchema.safeParse(req.params);

  if (!params.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }

  try {
    const stock = await findStockBySymbol(symbol);
    if (!stock) {
      res.status(404).json({ error: "Stock not found" });
      return;
    }

    const deleted = await db
      .delete(stockNotes)
      .where(
        and(
          eq(stockNotes.id, params.data.noteId),
          eq(stockNotes.stockId, stock.id),
          eq(stockNotes.userId, req.userId!)
        )
      )
      .returning({ id: stockNotes.id });

    if (deleted.length === 0) {
      res.status(404).json({ error: "Note not found" });
      return;
    }

    res.json({ message: "Note deleted" });
  } catch (err) {
    console.error("Stock note delete error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Get stock detail with price history
router.get("/:symbol", authenticate, async (req: Request, res: Response) => {
  const { symbol } = req.params;

  try {
    const [stock] = await db
      .select({
        id: stocks.id,
        symbol: stocks.symbol,
        name: stocks.name,
        sector: stocks.sector,
        current_price: stocks.currentPrice,
        daily_change: stocks.dailyChange,
        daily_change_percent: stocks.dailyChangePercent,
        market_cap: stocks.marketCap,
        volume: stocks.volume,
        updated_at: stocks.updatedAt,
      })
      .from(stocks)
      .where(eq(sql`UPPER(${stocks.symbol})`, symbol.toUpperCase()))
      .limit(1);

    if (!stock) {
      res.status(404).json({ error: "Stock not found" });
      return;
    }

    const history = await db
      .select({
        date: stockPriceHistory.date,
        open: stockPriceHistory.open,
        high: stockPriceHistory.high,
        low: stockPriceHistory.low,
        close: stockPriceHistory.close,
        volume: stockPriceHistory.volume,
      })
      .from(stockPriceHistory)
      .where(eq(stockPriceHistory.stockId, stock.id))
      .orderBy(asc(stockPriceHistory.date));

    // Compute some basic stats from history
    const prices = history.map((r) => parseFloat(r.close));
    const high52w = Math.max(...prices);
    const low52w = Math.min(...prices);
    const avgVolume = Math.round(
      history.reduce((sum, r) => sum + r.volume, 0) / history.length
    );

    res.json({
      stock: {
        ...stock,
        high_52w: high52w,
        low_52w: low52w,
        avg_volume: avgVolume,
      },
      price_history: history,
    });
  } catch (err) {
    console.error("Stock detail error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
