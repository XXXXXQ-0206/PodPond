"""Add a bounded expiry timestamp to original spill records."""

from alembic import op
from sqlalchemy import inspect
import sqlalchemy as sa

revision = "0002_spill_retention"
down_revision = "0001_console_state"
branch_labels = None
depends_on = None


def upgrade() -> None:
    connection = op.get_bind()
    columns = {column["name"] for column in inspect(connection).get_columns("console_spill")}
    if "created_at" not in columns:
        op.add_column("console_spill", sa.Column("created_at", sa.DateTime(timezone=True), nullable=True))
    op.execute(sa.text("UPDATE console_spill SET created_at=CURRENT_TIMESTAMP WHERE created_at IS NULL"))
    indexes = {index["name"] for index in inspect(connection).get_indexes("console_spill")}
    if "ix_console_spill_created_at" not in indexes:
        op.create_index("ix_console_spill_created_at", "console_spill", ["created_at"])


def downgrade() -> None:
    indexes = {index["name"] for index in inspect(op.get_bind()).get_indexes("console_spill")}
    if "ix_console_spill_created_at" in indexes:
        op.drop_index("ix_console_spill_created_at", table_name="console_spill")
    columns = {column["name"] for column in inspect(op.get_bind()).get_columns("console_spill")}
    if "created_at" in columns:
        op.drop_column("console_spill", "created_at")
