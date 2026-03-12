import { Router, Response } from "express";
import { z } from "zod";
import { eq, and, sql } from "drizzle-orm";
import { db } from "../db/pool";
import { stocks, portfolioStocks, tags, portfolioStockTags } from "../db/schema";
import { authenticate, AuthRequest } from "../middleware/auth";

const router = Router();

const addStockSchema = z.object({
  symbol: z.string().min(1).max(10),
});

const updateNotesSchema = z.object({
  notes: z.string().max(2000).nullable(),
});

const createTagSchema = z.object({
  name: z.string().min(1).max(50),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#6200ea"),
});

const attachTagSchema = z.object({
  tagId: z.number().int().positive(),
});

router.get("/", authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const portfolioItems = await db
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
        notes: portfolioStocks.notes,
        portfolio_stock_id: portfolioStocks.id,
      })
      .from(portfolioStocks)
      .innerJoin(stocks, eq(stocks.id, portfolioStocks.stockId))
      .where(eq(portfolioStocks.userId, req.userId!))
      .orderBy(sql`${portfolioStocks.addedAt} DESC`);

    const portfolioStockIds = portfolioItems.map((p) => p.portfolio_stock_id);

    let tagsByPortfolioStock: Record<number, Array<{ id: number; name: string; color: string }>> = {};
    if (portfolioStockIds.length > 0) {
      const tagLinks = await db
        .select({
          portfolioStockId: portfolioStockTags.portfolioStockId,
          tagId: tags.id,
          tagName: tags.name,
          tagColor: tags.color,
        })
        .from(portfolioStockTags)
        .innerJoin(tags, eq(tags.id, portfolioStockTags.tagId))
        .where(sql`${portfolioStockTags.portfolioStockId} IN ${portfolioStockIds}`);

      for (const link of tagLinks) {
        if (!tagsByPortfolioStock[link.portfolioStockId]) {
          tagsByPortfolioStock[link.portfolioStockId] = [];
        }
        tagsByPortfolioStock[link.portfolioStockId].push({
          id: link.tagId,
          name: link.tagName,
          color: link.tagColor,
        });
      }
    }

    const result = portfolioItems.map((p) => ({
      id: p.id,
      symbol: p.symbol,
      name: p.name,
      sector: p.sector,
      current_price: p.current_price,
      daily_change: p.daily_change,
      daily_change_percent: p.daily_change_percent,
      market_cap: p.market_cap,
      volume: p.volume,
      added_at: p.added_at,
      notes: p.notes,
      tags: tagsByPortfolioStock[p.portfolio_stock_id] || [],
    }));

    const totalValue = result.reduce(
      (sum, r) => sum + parseFloat(r.current_price),
      0
    );
    const totalDailyChange = result.reduce(
      (sum, r) => sum + parseFloat(r.daily_change),
      0
    );

    const userTags = await db
      .select({ id: tags.id, name: tags.name, color: tags.color })
      .from(tags)
      .where(eq(tags.userId, req.userId!))
      .orderBy(tags.name);

    res.json({
      stocks: result,
      summary: {
        total_stocks: result.length,
        total_value: Math.round(totalValue * 100) / 100,
        total_daily_change: Math.round(totalDailyChange * 100) / 100,
      },
      all_tags: userTags,
    });
  } catch (err) {
    console.error("Portfolio fetch error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/stocks", authenticate, async (req: AuthRequest, res: Response) => {
  const parsed = addStockSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() });
    return;
  }

  const { symbol } = parsed.data;

  try {
    const [stock] = await db
      .select({ id: stocks.id, symbol: stocks.symbol, name: stocks.name })
      .from(stocks)
      .where(eq(sql`UPPER(${stocks.symbol})`, symbol.toUpperCase()))
      .limit(1);

    if (!stock) {
      res.status(404).json({ error: "Stock not found" });
      return;
    }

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

router.delete("/stocks/:symbol", authenticate, async (req: AuthRequest, res: Response) => {
  const { symbol } = req.params;

  try {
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

router.patch("/stocks/:symbol/notes", authenticate, async (req: AuthRequest, res: Response) => {
  const parsed = updateNotesSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() });
    return;
  }

  const { symbol } = req.params;
  const { notes } = parsed.data;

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

    const updated = await db
      .update(portfolioStocks)
      .set({ notes: notes || null })
      .where(
        and(
          eq(portfolioStocks.userId, req.userId!),
          eq(portfolioStocks.stockId, stock.id)
        )
      )
      .returning({ id: portfolioStocks.id, notes: portfolioStocks.notes });

    if (updated.length === 0) {
      res.status(404).json({ error: "Stock not found in portfolio" });
      return;
    }

    res.json({ message: "Notes updated", notes: updated[0].notes });
  } catch (err) {
    console.error("Update notes error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/tags", authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const userTags = await db
      .select({ id: tags.id, name: tags.name, color: tags.color, created_at: tags.createdAt })
      .from(tags)
      .where(eq(tags.userId, req.userId!))
      .orderBy(tags.name);

    res.json({ tags: userTags });
  } catch (err) {
    console.error("Get tags error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/tags", authenticate, async (req: AuthRequest, res: Response) => {
  const parsed = createTagSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() });
    return;
  }

  const { name, color } = parsed.data;

  try {
    const [existing] = await db
      .select({ id: tags.id })
      .from(tags)
      .where(
        and(
          eq(tags.userId, req.userId!),
          eq(sql`LOWER(${tags.name})`, name.toLowerCase())
        )
      )
      .limit(1);

    if (existing) {
      res.status(409).json({ error: "Tag with this name already exists" });
      return;
    }

    const [newTag] = await db
      .insert(tags)
      .values({ userId: req.userId!, name, color })
      .returning({ id: tags.id, name: tags.name, color: tags.color });

    res.status(201).json({ tag: newTag });
  } catch (err) {
    console.error("Create tag error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

router.patch("/tags/:tagId", authenticate, async (req: AuthRequest, res: Response) => {
  const { tagId } = req.params;
  const parsed = createTagSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() });
    return;
  }

  try {
    const [existing] = await db
      .select({ id: tags.id })
      .from(tags)
      .where(
        and(
          eq(tags.id, parseInt(tagId)),
          eq(tags.userId, req.userId!)
        )
      )
      .limit(1);

    if (!existing) {
      res.status(404).json({ error: "Tag not found" });
      return;
    }

    const updateData: { name?: string; color?: string } = {};
    if (parsed.data.name) updateData.name = parsed.data.name;
    if (parsed.data.color) updateData.color = parsed.data.color;

    if (Object.keys(updateData).length === 0) {
      res.status(400).json({ error: "No fields to update" });
      return;
    }

    const [updated] = await db
      .update(tags)
      .set(updateData)
      .where(eq(tags.id, parseInt(tagId)))
      .returning({ id: tags.id, name: tags.name, color: tags.color });

    res.json({ tag: updated });
  } catch (err) {
    console.error("Update tag error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/tags/:tagId", authenticate, async (req: AuthRequest, res: Response) => {
  const { tagId } = req.params;

  try {
    const deleted = await db
      .delete(tags)
      .where(
        and(
          eq(tags.id, parseInt(tagId)),
          eq(tags.userId, req.userId!)
        )
      )
      .returning({ id: tags.id });

    if (deleted.length === 0) {
      res.status(404).json({ error: "Tag not found" });
      return;
    }

    res.json({ message: "Tag deleted" });
  } catch (err) {
    console.error("Delete tag error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/stocks/:symbol/tags", authenticate, async (req: AuthRequest, res: Response) => {
  const parsed = attachTagSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request", details: parsed.error.flatten() });
    return;
  }

  const { symbol } = req.params;
  const { tagId } = parsed.data;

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

    const [portfolioStock] = await db
      .select({ id: portfolioStocks.id })
      .from(portfolioStocks)
      .where(
        and(
          eq(portfolioStocks.userId, req.userId!),
          eq(portfolioStocks.stockId, stock.id)
        )
      )
      .limit(1);

    if (!portfolioStock) {
      res.status(404).json({ error: "Stock not found in portfolio" });
      return;
    }

    const [tag] = await db
      .select({ id: tags.id })
      .from(tags)
      .where(
        and(
          eq(tags.id, tagId),
          eq(tags.userId, req.userId!)
        )
      )
      .limit(1);

    if (!tag) {
      res.status(404).json({ error: "Tag not found" });
      return;
    }

    await db
      .insert(portfolioStockTags)
      .values({ portfolioStockId: portfolioStock.id, tagId })
      .onConflictDoNothing();

    res.status(201).json({ message: "Tag attached to stock" });
  } catch (err) {
    console.error("Attach tag error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/stocks/:symbol/tags/:tagId", authenticate, async (req: AuthRequest, res: Response) => {
  const { symbol, tagId } = req.params;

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

    const [portfolioStock] = await db
      .select({ id: portfolioStocks.id })
      .from(portfolioStocks)
      .where(
        and(
          eq(portfolioStocks.userId, req.userId!),
          eq(portfolioStocks.stockId, stock.id)
        )
      )
      .limit(1);

    if (!portfolioStock) {
      res.status(404).json({ error: "Stock not found in portfolio" });
      return;
    }

    const deleted = await db
      .delete(portfolioStockTags)
      .where(
        and(
          eq(portfolioStockTags.portfolioStockId, portfolioStock.id),
          eq(portfolioStockTags.tagId, parseInt(tagId))
        )
      )
      .returning({ id: portfolioStockTags.id });

    if (deleted.length === 0) {
      res.status(404).json({ error: "Tag not attached to this stock" });
      return;
    }

    res.json({ message: "Tag detached from stock" });
  } catch (err) {
    console.error("Detach tag error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
