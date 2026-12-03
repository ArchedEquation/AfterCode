"""initial schema: the fifteen Aftercode tables.

Runs on PostgreSQL (JSONB + pgvector) and on SQLite (JSON fallback). The pgvector
extension and the HNSW index are created only on PostgreSQL.

Revision ID: 0001
Revises: 
Create Date: 2026-11-14 15:39:05.311184
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

import app.models
from sqlalchemy.dialects import postgresql

revision: str = '0001'
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    is_postgres = op.get_bind().dialect.name == "postgresql"
    if is_postgres:
        op.execute("CREATE EXTENSION IF NOT EXISTS vector")

    op.create_table('repositories',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('github_id', sa.BigInteger(), nullable=False),
    sa.Column('owner', sa.Text(), nullable=False),
    sa.Column('name', sa.Text(), nullable=False),
    sa.Column('description', sa.Text(), nullable=True),
    sa.Column('repository_url', sa.Text(), nullable=False),
    sa.Column('primary_language', sa.Text(), nullable=True),
    sa.Column('default_branch', sa.Text(), nullable=True),
    sa.Column('head_sha', sa.String(length=64), nullable=True),
    sa.Column('created_at', app.models.UTCDateTime(), nullable=True),
    sa.Column('last_commit_at', app.models.UTCDateTime(), nullable=True),
    sa.Column('registered_at', app.models.UTCDateTime(), nullable=False),
    sa.Column('ingested_at', app.models.UTCDateTime(), nullable=True),
    sa.Column('status', sa.Text(), nullable=False),
    sa.Column('error', sa.Text(), nullable=True),
    sa.Column('progress', sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.Column('metadata', sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('github_id')
    )
    with op.batch_alter_table('repositories', schema=None) as batch_op:
        batch_op.create_index('ix_repositories_owner_name', ['owner', 'name'], unique=False)
        batch_op.create_index('ix_repositories_status', ['status'], unique=False)

    op.create_table('agent_runs',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('repository_id', sa.Uuid(), nullable=False),
    sa.Column('agent_name', sa.Text(), nullable=False),
    sa.Column('status', sa.Text(), nullable=False),
    sa.Column('mode', sa.Text(), nullable=False),
    sa.Column('model', sa.Text(), nullable=True),
    sa.Column('started_at', app.models.UTCDateTime(), nullable=False),
    sa.Column('finished_at', app.models.UTCDateTime(), nullable=True),
    sa.Column('error', sa.Text(), nullable=True),
    sa.Column('usage', sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.Column('output', sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.ForeignKeyConstraint(['repository_id'], ['repositories.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    with op.batch_alter_table('agent_runs', schema=None) as batch_op:
        batch_op.create_index('ix_agent_runs_repo', ['repository_id', 'started_at'], unique=False)

    op.create_table('ambitions',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('repository_id', sa.Uuid(), nullable=False),
    sa.Column('title', sa.Text(), nullable=False),
    sa.Column('description', sa.Text(), nullable=False),
    sa.Column('status', sa.Text(), nullable=False),
    sa.Column('origin', sa.Text(), nullable=False),
    sa.Column('related_code', sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.Column('confidence', sa.Float(), nullable=False),
    sa.ForeignKeyConstraint(['repository_id'], ['repositories.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    with op.batch_alter_table('ambitions', schema=None) as batch_op:
        batch_op.create_index('ix_ambitions_repo', ['repository_id'], unique=False)

    op.create_table('analysis_claims',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('repository_id', sa.Uuid(), nullable=False),
    sa.Column('claim_type', sa.Text(), nullable=False),
    sa.Column('claim_text', sa.Text(), nullable=False),
    sa.Column('classification', sa.Text(), nullable=False),
    sa.Column('confidence', sa.Float(), nullable=False),
    sa.Column('status', sa.Text(), nullable=False),
    sa.Column('reasoning', sa.Text(), nullable=False),
    sa.Column('agent_name', sa.Text(), nullable=True),
    sa.Column('subject_type', sa.Text(), nullable=True),
    sa.Column('subject_id', sa.Uuid(), nullable=True),
    sa.Column('attribute_key', sa.Text(), nullable=True),
    sa.Column('validation', sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.Column('created_at', app.models.UTCDateTime(), nullable=False),
    sa.ForeignKeyConstraint(['repository_id'], ['repositories.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    with op.batch_alter_table('analysis_claims', schema=None) as batch_op:
        batch_op.create_index('ix_claims_repo_type', ['repository_id', 'claim_type'], unique=False)
        batch_op.create_index('ix_claims_subject', ['subject_type', 'subject_id'], unique=False)

    op.create_table('contributors',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('repository_id', sa.Uuid(), nullable=False),
    sa.Column('identity_key', sa.Text(), nullable=False),
    sa.Column('display_name', sa.Text(), nullable=False),
    sa.Column('github_login', sa.Text(), nullable=True),
    sa.Column('commit_count', sa.Integer(), nullable=False),
    sa.Column('first_activity_at', app.models.UTCDateTime(), nullable=True),
    sa.Column('last_activity_at', app.models.UTCDateTime(), nullable=True),
    sa.Column('metadata', sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.ForeignKeyConstraint(['repository_id'], ['repositories.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('repository_id', 'identity_key', name='uq_contributor_identity')
    )
    with op.batch_alter_table('contributors', schema=None) as batch_op:
        batch_op.create_index('ix_contributors_repo', ['repository_id'], unique=False)

    op.create_table('conversation_messages',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('conversation_id', sa.Uuid(), nullable=False),
    sa.Column('repository_id', sa.Uuid(), nullable=False),
    sa.Column('role', sa.Text(), nullable=False),
    sa.Column('content', sa.Text(), nullable=False),
    sa.Column('evidence', sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.Column('metadata', sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.Column('created_at', app.models.UTCDateTime(), nullable=False),
    sa.ForeignKeyConstraint(['repository_id'], ['repositories.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    with op.batch_alter_table('conversation_messages', schema=None) as batch_op:
        batch_op.create_index('ix_messages_conversation', ['conversation_id', 'created_at'], unique=False)

    op.create_table('decisions',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('repository_id', sa.Uuid(), nullable=False),
    sa.Column('title', sa.Text(), nullable=False),
    sa.Column('problem_context', sa.Text(), nullable=False),
    sa.Column('decision_summary', sa.Text(), nullable=False),
    sa.Column('alternatives', sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.Column('observed_implementation', sa.Text(), nullable=False),
    sa.Column('outcome', sa.Text(), nullable=False),
    sa.Column('decision_type', sa.Text(), nullable=False),
    sa.Column('explicit_or_inferred', sa.Text(), nullable=False),
    sa.Column('decided_at', app.models.UTCDateTime(), nullable=True),
    sa.Column('confidence', sa.Float(), nullable=False),
    sa.ForeignKeyConstraint(['repository_id'], ['repositories.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    with op.batch_alter_table('decisions', schema=None) as batch_op:
        batch_op.create_index('ix_decisions_repo', ['repository_id'], unique=False)

    op.create_table('evidence_sources',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('repository_id', sa.Uuid(), nullable=False),
    sa.Column('source_type', sa.Text(), nullable=False),
    sa.Column('external_id', sa.Text(), nullable=False),
    sa.Column('title', sa.Text(), nullable=False),
    sa.Column('source_url', sa.Text(), nullable=False),
    sa.Column('content', sa.Text(), nullable=False),
    sa.Column('content_hash', sa.String(length=64), nullable=False),
    sa.Column('occurred_at', app.models.UTCDateTime(), nullable=True),
    sa.Column('actor', sa.Text(), nullable=True),
    sa.Column('metadata', sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.ForeignKeyConstraint(['repository_id'], ['repositories.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('repository_id', 'external_id', name='uq_evidence_external')
    )
    with op.batch_alter_table('evidence_sources', schema=None) as batch_op:
        batch_op.create_index('ix_evidence_repo_time', ['repository_id', 'occurred_at'], unique=False)
        batch_op.create_index('ix_evidence_repo_type', ['repository_id', 'source_type'], unique=False)

    op.create_table('ghost_profiles',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('repository_id', sa.Uuid(), nullable=False),
    sa.Column('identity', sa.Text(), nullable=False),
    sa.Column('biography', sa.Text(), nullable=False),
    sa.Column('original_vision', sa.Text(), nullable=False),
    sa.Column('engineering_philosophy', sa.Text(), nullable=False),
    sa.Column('development_personality', sa.Text(), nullable=False),
    sa.Column('legacy_summary', sa.Text(), nullable=False),
    sa.Column('personality_metadata', sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.Column('generated_at', app.models.UTCDateTime(), nullable=False),
    sa.ForeignKeyConstraint(['repository_id'], ['repositories.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('repository_id')
    )
    op.create_table('milestones',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('repository_id', sa.Uuid(), nullable=False),
    sa.Column('title', sa.Text(), nullable=False),
    sa.Column('description', sa.Text(), nullable=False),
    sa.Column('interpretation', sa.Text(), nullable=True),
    sa.Column('kind', sa.Text(), nullable=False),
    sa.Column('milestone_date', app.models.UTCDateTime(), nullable=True),
    sa.Column('end_date', app.models.UTCDateTime(), nullable=True),
    sa.Column('confidence', sa.Float(), nullable=False),
    sa.ForeignKeyConstraint(['repository_id'], ['repositories.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    with op.batch_alter_table('milestones', schema=None) as batch_op:
        batch_op.create_index('ix_milestones_repo_date', ['repository_id', 'milestone_date'], unique=False)

    op.create_table('claim_evidence',
    sa.Column('claim_id', sa.Uuid(), nullable=False),
    sa.Column('evidence_id', sa.Uuid(), nullable=False),
    sa.Column('relationship_type', sa.Text(), nullable=False),
    sa.ForeignKeyConstraint(['claim_id'], ['analysis_claims.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['evidence_id'], ['evidence_sources.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('claim_id', 'evidence_id', 'relationship_type')
    )
    with op.batch_alter_table('claim_evidence', schema=None) as batch_op:
        batch_op.create_index('ix_claim_evidence_evidence', ['evidence_id'], unique=False)

    op.create_table('code_artifacts',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('repository_id', sa.Uuid(), nullable=False),
    sa.Column('path', sa.Text(), nullable=False),
    sa.Column('artifact_type', sa.Text(), nullable=False),
    sa.Column('language', sa.Text(), nullable=True),
    sa.Column('size_bytes', sa.BigInteger(), nullable=False),
    sa.Column('evidence_id', sa.Uuid(), nullable=True),
    sa.Column('metadata', sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.ForeignKeyConstraint(['evidence_id'], ['evidence_sources.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['repository_id'], ['repositories.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('repository_id', 'artifact_type', 'path', name='uq_artifact_path')
    )
    with op.batch_alter_table('code_artifacts', schema=None) as batch_op:
        batch_op.create_index('ix_artifacts_repo', ['repository_id'], unique=False)

    op.create_table('embeddings',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('repository_id', sa.Uuid(), nullable=False),
    sa.Column('evidence_id', sa.Uuid(), nullable=True),
    sa.Column('claim_id', sa.Uuid(), nullable=True),
    sa.Column('content_hash', sa.String(length=64), nullable=False),
    sa.Column('model', sa.Text(), nullable=False),
    sa.Column('embedding', app.models.EmbeddingVector(), nullable=False),
    sa.ForeignKeyConstraint(['claim_id'], ['analysis_claims.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['evidence_id'], ['evidence_sources.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['repository_id'], ['repositories.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('claim_id'),
    sa.UniqueConstraint('evidence_id')
    )
    with op.batch_alter_table('embeddings', schema=None) as batch_op:
        batch_op.create_index('ix_embeddings_repo', ['repository_id'], unique=False)

    op.create_table('historical_events',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('repository_id', sa.Uuid(), nullable=False),
    sa.Column('event_type', sa.Text(), nullable=False),
    sa.Column('event_timestamp', app.models.UTCDateTime(), nullable=False),
    sa.Column('actor_id', sa.Uuid(), nullable=True),
    sa.Column('evidence_id', sa.Uuid(), nullable=True),
    sa.Column('title', sa.Text(), nullable=False),
    sa.Column('description', sa.Text(), nullable=False),
    sa.Column('source_url', sa.Text(), nullable=False),
    sa.Column('significance', sa.Float(), nullable=False),
    sa.Column('interpretation', sa.Text(), nullable=True),
    sa.Column('raw_data', sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.ForeignKeyConstraint(['actor_id'], ['contributors.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['evidence_id'], ['evidence_sources.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['repository_id'], ['repositories.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    with op.batch_alter_table('historical_events', schema=None) as batch_op:
        batch_op.create_index('ix_events_repo_significance', ['repository_id', 'significance'], unique=False)
        batch_op.create_index('ix_events_repo_time', ['repository_id', 'event_timestamp'], unique=False)
        batch_op.create_index('ix_events_repo_type', ['repository_id', 'event_type'], unique=False)

    op.create_table('relationships',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('repository_id', sa.Uuid(), nullable=False),
    sa.Column('source_evidence_id', sa.Uuid(), nullable=False),
    sa.Column('target_evidence_id', sa.Uuid(), nullable=False),
    sa.Column('relationship_type', sa.Text(), nullable=False),
    sa.Column('origin', sa.Text(), nullable=False),
    sa.Column('basis', sa.Text(), nullable=False),
    sa.Column('confidence', sa.Float(), nullable=False),
    sa.Column('metadata', sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.ForeignKeyConstraint(['repository_id'], ['repositories.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['source_evidence_id'], ['evidence_sources.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['target_evidence_id'], ['evidence_sources.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('repository_id', 'source_evidence_id', 'target_evidence_id', 'relationship_type', name='uq_relationship_edge')
    )
    with op.batch_alter_table('relationships', schema=None) as batch_op:
        batch_op.create_index('ix_relationships_repo', ['repository_id'], unique=False)
        batch_op.create_index('ix_relationships_source', ['source_evidence_id'], unique=False)
        batch_op.create_index('ix_relationships_target', ['target_evidence_id'], unique=False)

    if is_postgres:
        op.execute(
            "CREATE INDEX ix_embeddings_vector ON embeddings "
            "USING hnsw (embedding vector_cosine_ops)"
        )


def downgrade() -> None:
    with op.batch_alter_table('relationships', schema=None) as batch_op:
        batch_op.drop_index('ix_relationships_target')
        batch_op.drop_index('ix_relationships_source')
        batch_op.drop_index('ix_relationships_repo')

    op.drop_table('relationships')
    with op.batch_alter_table('historical_events', schema=None) as batch_op:
        batch_op.drop_index('ix_events_repo_type')
        batch_op.drop_index('ix_events_repo_time')
        batch_op.drop_index('ix_events_repo_significance')

    op.drop_table('historical_events')
    with op.batch_alter_table('embeddings', schema=None) as batch_op:
        batch_op.drop_index('ix_embeddings_repo')

    op.drop_table('embeddings')
    with op.batch_alter_table('code_artifacts', schema=None) as batch_op:
        batch_op.drop_index('ix_artifacts_repo')

    op.drop_table('code_artifacts')
    with op.batch_alter_table('claim_evidence', schema=None) as batch_op:
        batch_op.drop_index('ix_claim_evidence_evidence')

    op.drop_table('claim_evidence')
    with op.batch_alter_table('milestones', schema=None) as batch_op:
        batch_op.drop_index('ix_milestones_repo_date')

    op.drop_table('milestones')
    op.drop_table('ghost_profiles')
    with op.batch_alter_table('evidence_sources', schema=None) as batch_op:
        batch_op.drop_index('ix_evidence_repo_type')
        batch_op.drop_index('ix_evidence_repo_time')

    op.drop_table('evidence_sources')
    with op.batch_alter_table('decisions', schema=None) as batch_op:
        batch_op.drop_index('ix_decisions_repo')

    op.drop_table('decisions')
    with op.batch_alter_table('conversation_messages', schema=None) as batch_op:
        batch_op.drop_index('ix_messages_conversation')

    op.drop_table('conversation_messages')
    with op.batch_alter_table('contributors', schema=None) as batch_op:
        batch_op.drop_index('ix_contributors_repo')

    op.drop_table('contributors')
    with op.batch_alter_table('analysis_claims', schema=None) as batch_op:
        batch_op.drop_index('ix_claims_subject')
        batch_op.drop_index('ix_claims_repo_type')

    op.drop_table('analysis_claims')
    with op.batch_alter_table('ambitions', schema=None) as batch_op:
        batch_op.drop_index('ix_ambitions_repo')

    op.drop_table('ambitions')
    with op.batch_alter_table('agent_runs', schema=None) as batch_op:
        batch_op.drop_index('ix_agent_runs_repo')

    op.drop_table('agent_runs')
    with op.batch_alter_table('repositories', schema=None) as batch_op:
        batch_op.drop_index('ix_repositories_status')
        batch_op.drop_index('ix_repositories_owner_name')

    op.drop_table('repositories')
