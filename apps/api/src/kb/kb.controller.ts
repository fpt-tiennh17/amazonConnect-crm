import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { KB_STATUSES, Permission } from '@crm/shared';
import { z } from 'zod';
import { Audit, RequirePermissions, SkipAudit } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import { KbService } from './kb.service';

const articleInput = z.object({
  title: z.string().trim().min(1).max(300),
  body: z.string().trim().min(1).max(100_000),
  category: z
    .string()
    .trim()
    .max(100)
    .nullish()
    .transform((v) => v || null),
  tags: z
    .array(z.string().trim().min(1).max(50))
    .max(20)
    .default([])
    .transform((a) => [...new Set(a)]),
  status: z.enum(KB_STATUSES),
});

const searchQuery = z.object({
  q: z.string().trim().max(500).default(''),
  status: z.enum(KB_STATUSES).optional(),
  category: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

@Controller('kb')
export class KbController {
  constructor(private readonly kb: KbService) {}

  @Get()
  @RequirePermissions(Permission.KbRead)
  search(@Query(new ZodPipe(searchQuery)) q: z.infer<typeof searchQuery>) {
    return this.kb.search(q.q, { status: q.status, category: q.category, limit: q.limit });
  }

  @Get('categories')
  @RequirePermissions(Permission.KbRead)
  categories() {
    return this.kb.categories();
  }

  @Get(':id')
  @RequirePermissions(Permission.KbRead)
  get(@Param('id', new ParseUUIDPipe()) id: string, @Query('edit') edit?: string) {
    return this.kb.get(id, edit !== '1');
  }

  @Post()
  @RequirePermissions(Permission.KbManage)
  @Audit('kb.create', 'kb_article')
  create(@Body(new ZodPipe(articleInput)) b: z.infer<typeof articleInput>) {
    return this.kb.create(b);
  }

  @Put(':id')
  @RequirePermissions(Permission.KbManage)
  @Audit('kb.update', 'kb_article')
  update(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(articleInput)) b: z.infer<typeof articleInput>) {
    return this.kb.update(id, b);
  }

  @Delete(':id')
  @RequirePermissions(Permission.KbManage)
  @Audit('kb.delete', 'kb_article')
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.kb.remove(id);
  }

  @Post(':id/feedback')
  @RequirePermissions(Permission.KbRead)
  @SkipAudit()
  feedback(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(z.object({ helpful: z.boolean() }))) b: { helpful: boolean }) {
    return this.kb.feedback(id, b.helpful);
  }
}
