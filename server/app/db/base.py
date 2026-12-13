from abc import ABC, abstractmethod
from datetime import datetime
from typing import Callable, Generic, Sequence, TypeVar

from app.models.common import Entity

T = TypeVar("T", bound=Entity)


class Repository(ABC, Generic[T]):
    """저장소 인터페이스.

    라우터/서비스는 이 인터페이스에만 의존한다. 이후 DB(PostgreSQL, MongoDB 등)가
    정해지면 이 클래스를 구현한 새 저장소로 교체하면 된다.
    """

    @abstractmethod
    def list(self, where: Callable[[T], bool] | None = None) -> list[T]: ...

    @abstractmethod
    def get(self, entity_id: str) -> T | None: ...

    @abstractmethod
    def create(self, entity: T) -> T: ...

    @abstractmethod
    def update(self, entity: T, *, expected_updated_at: datetime | None = None) -> T | None:
        """같은 id의 객체를 교체한다. 객체가 없거나 요청한 버전과 다르면 None을 반환한다."""

    @abstractmethod
    def update_many(self, changes: Sequence[tuple[T, datetime | None]]) -> bool:
        """모든 대상 행이 예상 버전일 때에만 한 번에 교체한다."""

    @abstractmethod
    def delete(self, entity_id: str) -> bool: ...
