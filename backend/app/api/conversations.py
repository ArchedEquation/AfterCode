"""Conversation history."""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.chat import conversation_messages
from app.db import get_db
from app.schemas import ConversationOut, ErrorResponse, MessageOut

router = APIRouter(prefix="/api/conversations", tags=["conversations"])


@router.get("/{conversation_id}", response_model=ConversationOut, responses={404: {"model": ErrorResponse}})
def conversation_history(conversation_id: uuid.UUID, db: Annotated[Session, Depends(get_db)]) -> ConversationOut:
    rows = conversation_messages(db, conversation_id)
    return ConversationOut(
        id=conversation_id, repository_id=rows[0].repository_id,
        messages=[
            MessageOut(id=m.id, role=m.role, content=m.content, evidence=m.evidence or [],
                       metadata=m.meta or {}, created_at=m.created_at)
            for m in rows
        ],
    )
