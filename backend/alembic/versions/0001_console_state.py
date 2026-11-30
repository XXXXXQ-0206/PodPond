"""Create the durable projection, event journal and bounded spill store."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0001_console_state"
down_revision = None
branch_labels = None
depends_on = None
state_type = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    # Earlier PodPond builds initialized these same tables during API startup.
    op.create_table(
        "console_projection",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("state", state_type, nullable=False),
        sa.PrimaryKeyConstraint("id"),
        if_not_exists=True,
    )
    op.create_table(
        "console_event",
        sa.Column("sequence", sa.BigInteger(), autoincrement=False, nullable=False),
        sa.Column("thread_id", sa.String(length=64), nullable=True),
        sa.Column("envelope", state_type, nullable=False),
        sa.PrimaryKeyConstraint("sequence"),
        if_not_exists=True,
    )
    op.create_index("ix_console_event_thread_sequence", "console_event", ["thread_id", "sequence"], if_not_exists=True)
    op.create_table(
        "console_spill",
        sa.Column("ref_id", sa.String(length=64), nullable=False),
        sa.Column("content", state_type, nullable=False),
        sa.PrimaryKeyConstraint("ref_id"),
        if_not_exists=True,
    )


def downgrade() -> None:
    op.drop_table("console_spill")
    op.drop_index("ix_console_event_thread_sequence", table_name="console_event")
    op.drop_table("console_event")
    op.drop_table("console_projection")
