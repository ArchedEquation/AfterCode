"""What If scenarios, their comparisons, and the Last Transmission.

Revision ID: 0003
Revises: 0002
Create Date: 2026-11-22 12:00:00
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

import app.models

revision: str = "0003"
down_revision: Union[str, None] = "0002"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

JSON = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")


def upgrade() -> None:
    op.create_table(
        "scenarios",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("repository_id", sa.Uuid(), nullable=False),
        sa.Column("parent_id", sa.Uuid(), nullable=True),
        sa.Column("scenario_type", sa.Text(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("question", sa.Text(), nullable=False),
        sa.Column("anchor", JSON, nullable=False),
        sa.Column("horizon_months", sa.Integer(), nullable=False),
        sa.Column("assumptions", JSON, nullable=False),
        sa.Column("result", JSON, nullable=False),
        sa.Column("mode", sa.Text(), nullable=False),
        sa.Column("model", sa.Text(), nullable=True),
        sa.Column("created_at", app.models.UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(["repository_id"], ["repositories.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["parent_id"], ["scenarios.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    with op.batch_alter_table("scenarios", schema=None) as batch_op:
        batch_op.create_index("ix_scenarios_repo", ["repository_id", "created_at"], unique=False)

    op.create_table(
        "scenario_comparisons",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("repository_id", sa.Uuid(), nullable=False),
        sa.Column("first_id", sa.Uuid(), nullable=False),
        sa.Column("second_id", sa.Uuid(), nullable=False),
        sa.Column("result", JSON, nullable=False),
        sa.Column("model", sa.Text(), nullable=True),
        sa.Column("created_at", app.models.UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(["repository_id"], ["repositories.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["first_id"], ["scenarios.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["second_id"], ["scenarios.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    with op.batch_alter_table("scenario_comparisons", schema=None) as batch_op:
        batch_op.create_index("ix_comparisons_pair", ["first_id", "second_id"], unique=False)

    op.create_table(
        "transmissions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("repository_id", sa.Uuid(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("current", sa.Boolean(), nullable=False),
        sa.Column("data", JSON, nullable=False),
        sa.Column("mode", sa.Text(), nullable=False),
        sa.Column("model", sa.Text(), nullable=True),
        sa.Column("created_at", app.models.UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(["repository_id"], ["repositories.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    with op.batch_alter_table("transmissions", schema=None) as batch_op:
        batch_op.create_index("ix_transmissions_repo_version", ["repository_id", "version"], unique=False)


def downgrade() -> None:
    with op.batch_alter_table("transmissions", schema=None) as batch_op:
        batch_op.drop_index("ix_transmissions_repo_version")
    op.drop_table("transmissions")
    with op.batch_alter_table("scenario_comparisons", schema=None) as batch_op:
        batch_op.drop_index("ix_comparisons_pair")
    op.drop_table("scenario_comparisons")
    with op.batch_alter_table("scenarios", schema=None) as batch_op:
        batch_op.drop_index("ix_scenarios_repo")
    op.drop_table("scenarios")
