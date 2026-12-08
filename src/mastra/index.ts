import { Mastra } from '@mastra/core/mastra'
import { LibSQLStore } from '@mastra/libsql'
import { PinoLogger } from '@mastra/loggers'
import { Observability, MastraStorageExporter, SensitiveDataFilter } from '@mastra/observability'
import { classifierAgent, triageAgent } from './agents'
import { kbVector } from './rag/instance'
import { scorers } from './scorers'
import { ticketWorkflow } from './workflows/ticket-workflow'
import { dbUrl } from './lib/paths'

export const mastra = new Mastra({
  agents: { triageAgent, classifierAgent },
  workflows: { ticketWorkflow },
  scorers,
  vectors: { kbVector },
  storage: new LibSQLStore({ id: 'triage-storage', url: dbUrl() }),
  logger: new PinoLogger({ name: 'agent-triage-desk', level: (process.env.LOG_LEVEL as any) ?? 'info' }),
  observability: new Observability({
    configs: {
      default: {
        serviceName: 'agent-triage-desk',
        exporters: [new MastraStorageExporter()],
        spanOutputProcessors: [new SensitiveDataFilter()],
      },
    },
  }),
})
