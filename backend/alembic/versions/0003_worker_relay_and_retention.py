"""Split high-frequency worker heartbeat and model relay state out of console_projection."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0003_worker_relay_and_retention"
down_revision = "0002_spill_retention"
branch_labels = None
depends_on = None
document = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.create_table(
        "console_relay_state",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("state", document, nullable=False),
        sa.PrimaryKeyConstraint("id"),
        if_not_exists=True,
    )
    op.create_table(
        "console_worker_heartbeat",
        sa.Column("worker_id", sa.String(length=128), nullable=False),
        sa.Column("heartbeat_epoch", sa.Float(), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False),
        sa.Column("row", document, nullable=False),
        sa.PrimaryKeyConstraint("worker_id"),
        if_not_exists=True,
    )
    op.create_index(
        "ix_console_worker_heartbeat_epoch",
        "console_worker_heartbeat",
        ["heartbeat_epoch"],
        if_not_exists=True,
    )


def downgrade() -> None:
    op.drop_index("ix_console_worker_heartbeat_epoch", table_name="console_worker_heartbeat")
    op.drop_table("console_worker_heartbeat")
    op.drop_table("console_relay_state")
