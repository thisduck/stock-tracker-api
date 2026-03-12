import { Router, Response } from "express";
import { z } from "zod";
import { eq, and, sql } from "drizzle-orm";
import { db } from "../db/pool";
import {
  stocks,
  portfolioStocks,
  portfolioStockNotes,
  portfolioStockTags,
} from "../db/schema";
import { authenticate, AuthRequest } from "../middleware/auth";

const router = Router();

const addStockSchema = z.object({
  symbol: z.string().min(1).max(10),
});

const updateNotesTagsSchema = z
  .object({
    note: z.string().max(2000).optional(),
    tags: z.array(z.string().min(1).max(30)).max(10).optional(),
  })
  .refine((data) => data.note !== undefined || data.tags !== undefined, {
    message: "At least one of note or tags is required",
  });

// Get user's portfolio
router.get("/", authenticate, async (req: AuthRequest, res: Response) => {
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
        added_at: portfolioStocks.addedAt,
      })
      .from(portfolioStocks)
      .innerJoin(stocks, eq(stocks.id, portfolioStocks.stockId))
      .where(eq(portfolioStocks.userId, req.userId!))
      .orderBy(sql`${portfolioStocks.addedAt} DESC`);

    const noteRows = await db
      .select({ symbol: stocks.symbol, note: portfolioStockNotes.note })
      .from(portfolioStockNotes)
      .innerJoin(stocks, eq(stocks.id, portfolioStockNotes.stockId))
      .where(eq(portfolioStockNotes.userId, req.userId!));

    const tagRows = await db
      .select({ symbol: stocks.symbol, tag: portfolioStockTags.tag })
      .from(portfolioStockTags)
      .innerJoin(stocks, eq(stocks.id, portfolioStockTags.stockId))
      .where(eq(portfolioStockTags.userId, req.userId!));

    const notesBySymbol = new Map(noteRows.map((row) => [row.symbol, row.note]));
    const tagsBySymbol = new Map<string, string[]>();

    for (const row of tagRows) {
      const current = tagsBySymbol.get(row.symbol) ?? [];
      current.push(row.tag);
      tagsBySymbol.set(row.symbol, current);
    }

    const portfolioWithNotesAndTags = result.map((stockRow) => ({
      ...stockRow,
      note: notesBySymbol.get(stockRow.symbol) ?? null,
      tags: tagsBySymbol.get(stockRow.symbol) ?? [],
    }));

    // Compute simple portfolio summary
    const totalValue = result.reduce(
      (sum, r) => sum + parseFloat(r.current_price),
      0
    );
    const totalDailyChange = result.reduce(
      (sum, r) => sum + parseFloat(r.daily_change),
      0
    );

    res.json({
      stocks: portfolioWithNotesAndTags,
      summary: {
        total_stocks: result.length,
        total_value: Math.round(totalValue * 100) / 100,
        total_daily_change: Math.round(totalDailyChange * 100) / 100,
      },
    });
  } catch (err) {
    console.error("Portfolio fetch error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Add stock to portfolio
router.post("/stocks", authenticate, async (req: AuthRequest, res: Response) => {
  const parsed = addStockSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() });
    return;
  }

  const { symbol } = parsed.data;

  try {
    // Find the stock
    const [stock] = await db
      .select({ id: stocks.id, symbol: stocks.symbol, name: stocks.name })
      .from(stocks)
      .where(eq(sql`UPPER(${stocks.symbol})`, symbol.toUpperCase()))
      .limit(1);

    if (!stock) {
      res.status(404).json({ error: "Stock not found" });
      return;
    }

    // Check if already in portfolio
    const [existing] = await db
      .select({ id: portfolioStocks.id })
      .from(portfolioStocks)
      .where(
        and(
          eq(portfolioStocks.userId, req.userId!),
          eq(portfolioStocks.stockId, stock.id)
        )
      )
      .limit(1);

    if (existing) {
      res.status(409).json({ error: "Stock already in portfolio" });
      return;
    }

    await db
      .insert(portfolioStocks)
      .values({ userId: req.userId!, stockId: stock.id });

    res.status(201).json({ message: "Stock added to portfolio", stock: { symbol: stock.symbol, name: stock.name } });
  } catch (err) {
    console.error("Add to portfolio error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Remove stock from portfolio
router.delete("/stocks/:symbol", authenticate, async (req: AuthRequest, res: Response) => {
  const { symbol } = req.params;

  try {
    // Find the stock first
    const [stock] = await db
      .select({ id: stocks.id })
      .from(stocks)
      .where(eq(sql`UPPER(${stocks.symbol})`, symbol.toUpperCase()))
      .limit(1);

    if (!stock) {
      res.status(404).json({ error: "Stock not found in portfolio" });
      return;
    }

    const deleted = await db
      .delete(portfolioStocks)
      .where(
        and(
          eq(portfolioStocks.userId, req.userId!),
          eq(portfolioStocks.stockId, stock.id)
        )
      )
      .returning({ id: portfolioStocks.id });

    if (deleted.length === 0) {
      res.status(404).json({ error: "Stock not found in portfolio" });
      return;
    }

    res.json({ message: "Stock removed from portfolio" });
  } catch (err) {
    console.error("Remove from portfolio error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Update note and tags for a stock already in portfolio
router.put("/stocks/:symbol/notes-tags", authenticate, async (req: AuthRequest, res: Response) => {
  const parsed = updateNotesTagsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() });
    return;
  }

  const { symbol } = req.params;

  try {
    const [stock] = await db
      .select({ id: stocks.id, symbol: stocks.symbol })
      .from(stocks)
      .where(eq(sql`UPPER(${stocks.symbol})`, symbol.toUpperCase()))
      .limit(1);

    if (!stock) {
      res.status(404).json({ error: "Stock not found" });
      return;
    }

    const [inPortfolio] = await db
      .select({ id: portfolioStocks.id })
      .from(portfolioStocks)
      .where(
        and(
          eq(portfolioStocks.userId, req.userId!),
          eq(portfolioStocks.stockId, stock.id)
        )
      )
      .limit(1);

    if (!inPortfolio) {
      res.status(404).json({ error: "Stock not found in portfolio" });
      return;
    }

    const normalizedNote = parsed.data.note?.trim();
    const normalizedTags = parsed.data.tags
      ? Array.from(
          new Set(
            parsed.data.tags
              .map((tag) => tag.trim().toLowerCase())
              .filter((tag) => tag.length > 0)
          )
        )
      : undefined;

    await db.transaction(async (tx) => {
      if (parsed.data.note !== undefined) {
        if (!normalizedNote) {
          await tx
            .delete(portfolioStockNotes)
            .where(
              and(
                eq(portfolioStockNotes.userId, req.userId!),
                eq(portfolioStockNotes.stockId, stock.id)
              )
            );
        } else {
          await tx
            .insert(portfolioStockNotes)
            .values({
              userId: req.userId!,
              stockId: stock.id,
              note: normalizedNote,
            })
            .onConflictDoUpdate({
              target: [portfolioStockNotes.userId, portfolioStockNotes.stockId],
              set: {
                note: normalizedNote,
                updatedAt: sql`NOW()`,
              },
            });
        }
      }

      if (normalizedTags !== undefined) {
        await tx
          .delete(portfolioStockTags)
          .where(
            and(
              eq(portfolioStockTags.userId, req.userId!),
              eq(portfolioStockTags.stockId, stock.id)
            )
          );

        if (normalizedTags.length > 0) {
          await tx.insert(portfolioStockTags).values(
            normalizedTags.map((tag) => ({
              userId: req.userId!,
              stockId: stock.id,
              tag,
            }))
          );
        }
      }
    });

    res.json({
      message: "Note and tags updated",
      stock: stock.symbol,
      note: normalizedNote ?? null,
      tags: normalizedTags ?? null,
    });
  } catch (err) {
    console.error("Update note/tags error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
