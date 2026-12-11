"""Security-related exceptions shared by platform services."""


class AccessDenied(PermissionError):
    """Raised when a caller lacks permission to access a resource."""


class ResourceNotFound(LookupError):
    """Raised when a requested resource does not exist."""
