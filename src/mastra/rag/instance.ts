import { LibSQLVector } from '@mastra/libsql'
import kbIndex from '../data/kb-index.json' with { type: 'json' }
import { dbUrl } from '../lib/paths'
import { embedTexts } from './embed'
import { KnowledgeBase, type KbIndex } from './kb'

export const kbVector = new LibSQLVector({ id: 'kb-vector', url: dbUrl() })

export const knowledgeBase = new KnowledgeBase(kbIndex as KbIndex, kbVector, embedTexts)
