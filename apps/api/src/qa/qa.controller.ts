import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Permission } from '@crm/shared';
import { z } from 'zod';
import { Audit, RequirePermissions } from '../auth/decorators';
import { ZodPipe } from '../common/zod-body.pipe';
import { ContactLensService } from './contact-lens.service';
import {
  qaCandidatesQuery,
  qaCreateInput,
  qaEvaluationInput,
  qaFormInput,
  qaListQuery,
  qaRespondInput,
  type QaCandidatesParsed,
  type QaEvaluationParsed,
  type QaFormParsed,
  type QaListParsed,
} from './qa.schema';
import { QaService } from './qa.service';

@Controller('qa')
export class QaController {
  constructor(
    private readonly qa: QaService,
    private readonly lens: ContactLensService,
  ) {}

  @Get('forms')
  @RequirePermissions(Permission.QaEvaluate)
  forms() {
    return this.qa.forms();
  }

  @Post('forms')
  @RequirePermissions(Permission.QaEvaluate)
  @Audit('qa.form.create', 'qa_form')
  createForm(@Body(new ZodPipe(qaFormInput)) body: QaFormParsed) {
    return this.qa.createForm(body);
  }

  @Put('forms/:id')
  @RequirePermissions(Permission.QaEvaluate)
  @Audit('qa.form.update', 'qa_form')
  updateForm(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(qaFormInput)) body: QaFormParsed) {
    return this.qa.updateForm(id, body);
  }

  @Delete('forms/:id')
  @RequirePermissions(Permission.QaEvaluate)
  @Audit('qa.form.delete', 'qa_form')
  deleteForm(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.qa.deleteForm(id);
  }

  @Get('candidates')
  @RequirePermissions(Permission.QaEvaluate)
  candidates(@Query(new ZodPipe(qaCandidatesQuery)) q: QaCandidatesParsed) {
    return this.qa.candidates(q);
  }

  @Get('evaluations')
  @RequirePermissions(Permission.QaEvaluate)
  list(@Query(new ZodPipe(qaListQuery)) q: QaListParsed) {
    return this.qa.list(q);
  }

  /** The signed-in agent's own evaluations. */
  @Get('my-evaluations')
  @RequirePermissions(Permission.QaSelf)
  mine() {
    return this.qa.mine();
  }

  @Get('interactions/:id/evaluations')
  @RequirePermissions(Permission.InteractionRead)
  forInteraction(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.qa.forInteraction(id);
  }

  /** Contact Lens post-call analysis (transcript, sentiment) of a call. */
  @Get('interactions/:id/analysis')
  @RequirePermissions(Permission.QaEvaluate)
  @Audit('interaction.analysis.view', 'interaction')
  analysis(@Param('id', new ParseUUIDPipe()) id: string, @Query('refresh') refresh?: string) {
    return this.lens.get(id, refresh === '1');
  }

  @Post('evaluations')
  @RequirePermissions(Permission.QaEvaluate)
  @Audit('qa.evaluation.create', 'qa_evaluation')
  create(@Body(new ZodPipe(qaCreateInput)) body: z.infer<typeof qaCreateInput>) {
    return this.qa.create(body.interactionId, body.formId);
  }

  /** Evaluators see any evaluation; agents only their own submitted ones (checked in the service). */
  @Get('evaluations/:id')
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.qa.get(id);
  }

  @Put('evaluations/:id')
  @RequirePermissions(Permission.QaEvaluate)
  @Audit('qa.evaluation.update', 'qa_evaluation')
  update(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(qaEvaluationInput)) body: QaEvaluationParsed) {
    return this.qa.update(id, body);
  }

  @Post('evaluations/:id/respond')
  @RequirePermissions(Permission.QaSelf)
  @Audit('qa.evaluation.respond', 'qa_evaluation')
  respond(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(qaRespondInput)) body: z.infer<typeof qaRespondInput>) {
    return this.qa.respond(id, body.action, body.comment ?? null);
  }

  @Delete('evaluations/:id')
  @RequirePermissions(Permission.QaEvaluate)
  @Audit('qa.evaluation.delete', 'qa_evaluation')
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.qa.remove(id);
  }
}
