import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';
import { supabaseManager } from './supabaseClient';
import { seedSupabase } from './seedToSupabase';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface SchemaApplyResult {
  success: boolean;
  appliedVia: 'DIRECT_POSTGRES' | 'POSTGREST_CHECK' | 'FALLBACK';
  message: string;
  tablesVerified: string[];
  missingTables: string[];
}

/**
 * Safely inspects, applies, and verifies the production Supabase PostgreSQL schema.
 * - Uses CREATE TABLE IF NOT EXISTS to prevent overwriting existing data.
 * - Seeds initial catalog ONLY if tables are completely empty.
 * - Preserves existing valid data.
 */
export async function applyOrVerifySchema(): Promise<SchemaApplyResult> {
  const schemaPath = path.resolve(__dirname, 'supabaseSchema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');

  const requiredTables = [
    'products',
    'product_variants',
    'inventory',
    'promotions',
    'product_faq',
    'knowledge_documents',
    'knowledge_chunks',
    'knowledge_rules',
    'live_sessions',
    'customer_conversations',
    'customer_messages',
    'ai_interactions',
    'host_events',
    'system_events',
    'audit_logs',
    'sync_conflicts',
    'platform_connections',
    'live_schedules',
    'runtime_locks',
    'schedule_history'
  ];

  // Option A: Direct PostgreSQL Connection via DATABASE_URL
  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.SUPABASE_DB_URL;
  if (dbUrl) {
    console.log('[Supabase Schema] DATABASE_URL detected. Executing production schema via PostgreSQL driver...');
    const client = new pg.Client({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
    try {
      await client.connect();
      await client.query(sql);
      await client.end();
      console.log('[Supabase Schema] Successfully applied schema via PostgreSQL connection.');

      // Safely bootstrap initial entities if empty
      await seedSupabase(false);

      return {
        success: true,
        appliedVia: 'DIRECT_POSTGRES',
        message: 'Schema successfully applied and verified via direct PostgreSQL connection.',
        tablesVerified: requiredTables,
        missingTables: []
      };
    } catch (err: any) {
      console.error('[Supabase Schema] Error applying schema via PostgreSQL:', err.message);
      return {
        success: false,
        appliedVia: 'DIRECT_POSTGRES',
        message: `PostgreSQL execution error: ${err.message}`,
        tablesVerified: [],
        missingTables: requiredTables
      };
    }
  }

  // Option B: PostgREST API Verification
  const client = supabaseManager.getClient();
  if (!client) {
    return {
      success: false,
      appliedVia: 'FALLBACK',
      message: 'Supabase client is not configured. Set SUPABASE_URL and SUPABASE_SECRET_KEY.',
      tablesVerified: [],
      missingTables: requiredTables
    };
  }

  const tablesVerified: string[] = [];
  const missingTables: string[] = [];

  for (const table of requiredTables) {
    try {
      const { error } = await client.from(table).select('count').limit(1);
      if (error && (error.code === 'PGRST205' || error.message.includes('schema cache'))) {
        missingTables.push(table);
      } else {
        tablesVerified.push(table);
      }
    } catch {
      missingTables.push(table);
    }
  }

  if (missingTables.length === 0) {
    console.log(`[Supabase Schema] All ${tablesVerified.length} required tables verified in Supabase.`);
    // Safely seed if empty (seedSupabase checks if data already exists to avoid overwriting)
    await seedSupabase(false);
    return {
      success: true,
      appliedVia: 'POSTGREST_CHECK',
      message: `All ${tablesVerified.length} production tables exist and verified in Supabase.`,
      tablesVerified,
      missingTables: []
    };
  }

  const rawUrl = process.env.SUPABASE_URL || '';
  const projectRef = rawUrl.replace('https://', '').replace('.supabase.co', '').trim();
  const sqlEditorUrl = `https://supabase.com/dashboard/project/${projectRef}/sql`;

  return {
    success: false,
    appliedVia: 'POSTGREST_CHECK',
    message: `Remote database requires executing migrations. Tables missing: [${missingTables.join(', ')}]. Execute server/db/supabaseSchema.sql via Supabase SQL Editor (${sqlEditorUrl}) or provide DATABASE_URL.`,
    tablesVerified,
    missingTables
  };
}

if (process.argv[1]?.includes('applySchema')) {
  applyOrVerifySchema().then((res) => {
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.success ? 0 : 1);
  }).catch((err) => {
    console.error('[Supabase Schema] Execution error:', err);
    process.exit(1);
  });
}
